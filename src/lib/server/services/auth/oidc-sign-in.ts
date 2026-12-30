import * as oidc from 'openid-client';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { ProviderKind } from '#lib/domain/auth/identity-provider.ts';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import type { RecheckRequest } from '#lib/schemas/auth/recheck.ts';
import { userIdentities } from '../../database/schema.ts';
import type { AppDatabase, Queryable } from '../../database/connection.ts';
import { openSecret, sealSecret } from '../../crypto/secret-box.ts';
import { recordAudit } from '../audit/audit.ts';
import { serverLog } from '../logs/server-log.ts';
import {
	findUserByEmail,
	findUserById,
	insertUser,
	markSignedIn,
	toConsoleUser,
	type UserRow
} from '../users/users.ts';
import type { SignInClient } from './client.ts';
import { providerForSignIn, type ProviderForSignIn } from './identity-providers.ts';
import { recheckRefusal, type ConsoleCaller, type RecheckRefused } from './recheck.ts';
import { getSetting } from '../settings/settings.ts';
import { pruneSessions, startSession, type StartedSession } from './sessions.ts';
import { startChallenge, type StartedChallenge } from './sign-in-challenges.ts';
import { secondStepFor } from './sign-in-steps.ts';

/**
 * "Continue with <provider>" (SPEC-SIGN-IN S10): the authorisation code flow
 * with PKCE, `state` and `nonce`. openid-client checks the ID token's
 * issuer, audience, expiry and nonce, and (switched on below) its signature
 * against the provider's JWKS. The verifier, state and nonce travel in a 10-minute HttpOnly cookie,
 * sealed with SECRETS_KEY so it can be neither read nor forged.
 *
 * A person is found by (provider, subject); failing that, an account that has
 * never been used, with the same verified email, is linked on first sign-in (an
 * invite); failing that, the provider's new-people mode decides. An account in
 * use is never linked by email: whoever controls the provider, or an address
 * there, would own it. Its owner links the provider from Account instead.
 *
 * A sign-in ends in a session, or, when the server also asks after a provider, in the two-factor
 * step first (SPEC-ADMIN-SAFETY part 13).
 *
 * Linking from Account (SPEC-PHONE-SESSIONS part G) is the same flow with
 * another purpose, sealed in the cookie with the person's id. It never signs
 * anyone in, and a sign-in flow never links the account that is signed in.
 */
export const FLOW_COOKIE = 'bmuster_oidc';
export const FLOW_COOKIE_PATH = '/auth/oidc/';
const FLOW_MAX_AGE_SECONDS = 10 * 60;

/** Lax, because the provider sends the browser back from another site. */
export function flowCookieOptions() {
	return {
		path: FLOW_COOKIE_PATH,
		httpOnly: true,
		secure: true,
		sameSite: 'lax' as const,
		maxAge: FLOW_MAX_AGE_SECONDS
	};
}

/** Finds the provider's endpoints and keys. Tests pass one that allows a local http issuer. */
export type Discover = (
	provider: Pick<ProviderForSignIn, 'issuer' | 'clientId' | 'clientSecret'>
) => Promise<oidc.Configuration>;

/** Longer than a working provider takes, short enough for someone waiting on Save. */
const DISCOVERY_TIMEOUT_SECONDS = 10;

export const discoverProvider: Discover = (provider) =>
	oidc.discovery(new URL(provider.issuer), provider.clientId, provider.clientSecret, undefined, {
		timeout: DISCOVERY_TIMEOUT_SECONDS
	});

const purposeSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('sign-in'),
		returnTo: z.string(),
		/** Keep me signed in, as ticked on the sign-in page (SPEC-PHONE-SESSIONS part B). */
		remember: z.boolean()
	}),
	/** Links the provider to this person, who must still be the one signed in at the callback. */
	z.object({ kind: z.literal('link'), userId: z.string() })
]);
type Purpose = z.infer<typeof purposeSchema>;

const flowSchema = z.object({
	providerId: z.string(),
	verifier: z.string(),
	state: z.string(),
	nonce: z.string(),
	purpose: purposeSchema,
	expiresAtMs: z.number()
});

type Redirect = { kind: 'redirect'; authorizationUrl: URL; flowCookie: string };
type StartRefused = { kind: 'refused'; status: 403 | 404 | 409 | 429; message: string };
export type OidcStart = Redirect | StartRefused;

type FlowOptions = { secretsKey: Buffer; redirectUri: string; discover: Discover };

const UNAVAILABLE = 'That sign-in option is not available. Use another, or ask an admin.';
const FAILED = 'Sign-in with that provider did not work. Try again, or ask an admin.';
const TOO_LATE = 'That sign-in took too long or was started elsewhere. Try again.';
const LATE_REASON = 'flow-missing-or-expired';
const LINK_FAILED = 'Linking that provider did not work. Try again from Account.';

export function startOidcSignIn(
	database: Queryable,
	providerId: string,
	options: FlowOptions & { returnTo: string; remember: boolean },
	now: number
): Promise<OidcStart> {
	const purpose = {
		kind: 'sign-in',
		returnTo: options.returnTo,
		remember: options.remember
	} as const;
	return startFlow(database, providerId, purpose, options, now);
}

/**
 * Starts linking a provider to the person signed in, from Account: only one they have not
 * linked, and only when their sign-in was checked within the last 10 minutes, or is now.
 */
export async function startOidcLink(
	database: AppDatabase,
	providerId: string,
	options: FlowOptions & {
		person: ConsoleCaller & { ip: string; recheck: RecheckRequest };
	},
	now: number
): Promise<OidcStart | RecheckRefused> {
	const { user, sessionToken, ip, recheck } = options.person;
	if (hasIdentityAt(database, user.id, providerId)) {
		return { kind: 'refused', status: 409, message: 'You have already linked this provider.' };
	}
	const refusal = await recheckRefusal(
		{ database, secretsKey: options.secretsKey, user, sessionToken, ip, now },
		'link',
		recheck
	);
	if (refusal !== undefined) {
		return refusal;
	}
	return startFlow(database, providerId, { kind: 'link', userId: user.id }, options, now);
}

async function startFlow(
	database: Queryable,
	providerId: string,
	purpose: Purpose,
	options: FlowOptions,
	now: number
): Promise<OidcStart> {
	const provider = providerForSignIn(database, providerId, options.secretsKey);
	if (provider?.enabled !== true) {
		return { kind: 'refused', status: 404, message: UNAVAILABLE };
	}
	let config: oidc.Configuration;
	try {
		config = await options.discover(provider);
	} catch {
		return {
			kind: 'refused',
			status: 404,
			message: `BMuster could not reach ${provider.name}. Try again shortly, or ask an admin.`
		};
	}
	const verifier = oidc.randomPKCECodeVerifier();
	const flow: z.infer<typeof flowSchema> = {
		providerId: provider.id,
		verifier,
		state: oidc.randomState(),
		nonce: oidc.randomNonce(),
		purpose,
		expiresAtMs: now + FLOW_MAX_AGE_SECONDS * 1000
	};
	const authorizationUrl = oidc.buildAuthorizationUrl(config, {
		redirect_uri: options.redirectUri,
		scope: provider.scopes.join(' '),
		code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
		code_challenge_method: 'S256',
		state: flow.state,
		nonce: flow.nonce
	});
	const flowCookie = sealSecret(Buffer.from(JSON.stringify(flow), 'utf8'), options.secretsKey);
	return { kind: 'redirect', authorizationUrl, flowCookie };
}

export type OidcOutcome =
	| { kind: 'signed-in'; user: ConsoleUser; session: StartedSession; returnTo: string }
	/** The code or set-up step comes first (SPEC-ADMIN-SAFETY part 13). */
	| { kind: 'second-step'; challenge: StartedChallenge; returnTo: string }
	| { kind: 'linked' }
	| Refused;

type Refused = { kind: 'refused'; purpose: Purpose['kind']; message: string; reason: string };

type Claims = { subject: string; email: string | undefined; name: string | undefined };

/** The callback: the provider sent the browser back, whatever the flow was started for. */
export async function completeOidc(
	database: AppDatabase,
	providerId: string,
	options: {
		secretsKey: Buffer;
		/** The callback URL exactly as the provider sent the browser to it. */
		currentUrl: URL;
		flowCookie: string | undefined;
		discover: Discover;
		client: SignInClient;
		/** Who this browser is signed in as now, which a link is checked against. */
		signedIn: ConsoleUser | undefined;
	},
	now: number
): Promise<OidcOutcome> {
	const provider = providerForSignIn(database, providerId, options.secretsKey);
	if (provider?.enabled !== true) {
		return {
			kind: 'refused',
			purpose: 'sign-in',
			message: UNAVAILABLE,
			reason: 'provider-unavailable'
		};
	}
	const refuseSignIn = (reason: string, message: string, target: string): Refused => {
		recordAudit(
			database,
			{
				actor: { kind: 'system' },
				kind: 'sign-in-failed',
				target,
				machineId: null,
				detail: { method: provider.name, reason, ip: options.client.ip }
			},
			now
		);
		return { kind: 'refused', purpose: 'sign-in', message, reason };
	};

	const flow = openFlow(options.flowCookie, options.secretsKey);
	if (flow === undefined) {
		// Nothing was started here, so nothing failed: anyone can open this address, and an audit
		// entry each time would let a stranger fill the log.
		serverLog('info', 'auth', `A provider sign-in without its cookie, from ${options.client.ip}.`);
		return { kind: 'refused', purpose: 'sign-in', message: TOO_LATE, reason: LATE_REASON };
	}
	if (flow.providerId !== provider.id || flow.expiresAtMs <= now) {
		return refuseSignIn(LATE_REASON, TOO_LATE, provider.name);
	}
	const { purpose } = flow;
	switch (purpose.kind) {
		case 'sign-in': {
			const checked = await checkedClaims(provider, flow, options);
			if (checked.kind === 'failed') {
				return refuseSignIn(checked.reason, FAILED, provider.name);
			}
			const { claims } = checked;
			const resolved = resolveUser(database, provider, claims, options.client.ip, now);
			return resolved.kind === 'refused'
				? refuseSignIn(resolved.reason, resolved.message, claims.email ?? claims.subject)
				: signInAs(database, provider, resolved.user, purpose, options.client, now);
		}
		case 'link': {
			const { signedIn, client } = options;
			const refuseLink = (reason: string, message: string): Refused => {
				recordAudit(
					database,
					{
						actor:
							signedIn === undefined ? { kind: 'system' } : { kind: 'user', userId: signedIn.id },
						kind: 'provider-link-refused',
						target: provider.name,
						machineId: null,
						detail: { reason, ip: client.ip }
					},
					now
				);
				return { kind: 'refused', purpose: 'link', message, reason };
			};
			if (signedIn?.id !== purpose.userId) {
				return refuseLink(
					'someone-else-signed-in',
					'Whoever started this is no longer the person signed in here. Sign in, then link it from Account.'
				);
			}
			const checked = await checkedClaims(provider, flow, options);
			if (checked.kind === 'failed') {
				return refuseLink(checked.reason, LINK_FAILED);
			}
			const linked = linkFromAccount(
				database,
				provider,
				purpose.userId,
				checked.claims,
				client.ip,
				now
			);
			return linked.kind === 'linked' ? linked : refuseLink(linked.reason, linked.message);
		}
	}
}

/** Swaps the code and checks the ID token: who the provider says this is. */
async function checkedClaims(
	provider: ProviderForSignIn,
	flow: z.infer<typeof flowSchema>,
	options: { currentUrl: URL; discover: Discover }
): Promise<{ kind: 'claims'; claims: Claims } | { kind: 'failed'; reason: string }> {
	try {
		const config = await options.discover(provider);
		// openid-client trusts an ID token from the token endpoint without checking
		// its signature (OIDC Core 3.1.3.7 allows that over TLS). SPEC-SIGN-IN S10
		// checks it against the provider's JWKS anyway.
		oidc.enableNonRepudiationChecks(config);
		const tokens = await oidc.authorizationCodeGrant(config, options.currentUrl, {
			pkceCodeVerifier: flow.verifier,
			expectedState: flow.state,
			expectedNonce: flow.nonce,
			idTokenExpected: true
		});
		const idToken = tokens.claims();
		if (idToken === undefined) {
			return { kind: 'failed', reason: 'no-id-token' };
		}
		return {
			kind: 'claims',
			claims: {
				subject: idToken.sub,
				email: verifiedEmail(idToken, provider.kind),
				name: typeof idToken['name'] === 'string' ? idToken['name'] : undefined
			}
		};
	} catch (error) {
		return { kind: 'failed', reason: `token-check-failed: ${errorText(error)}` };
	}
}

function signInAs(
	database: AppDatabase,
	provider: ProviderForSignIn,
	user: ConsoleUser,
	purpose: Extract<Purpose, { kind: 'sign-in' }>,
	client: SignInClient,
	now: number
): OidcOutcome {
	const { returnTo, remember } = purpose;
	const step = getSetting(database, 'providerTwoFactor') ? secondStepFor(database, user) : 'none';
	if (step !== 'none') {
		const first = { method: provider.name, remember };
		const challenge = startChallenge(database, user.id, step, first, client, now);
		return { kind: 'second-step', challenge, returnTo };
	}
	const session = database.transaction((transaction) => {
		pruneSessions(transaction, now);
		markSignedIn(transaction, user.id, now);
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: user.id },
				kind: 'sign-in',
				target: user.email,
				machineId: null,
				detail: { method: provider.name, ip: client.ip }
			},
			now
		);
		return startSession(transaction, user.id, remember, client, now);
	});
	return { kind: 'signed-in', user, session, returnTo };
}

/** Links the account at the provider to the person who asked, unless it is somebody else's. */
function linkFromAccount(
	database: AppDatabase,
	provider: ProviderForSignIn,
	userId: string,
	claims: Claims,
	ip: string,
	now: number
): { kind: 'linked' } | { kind: 'refused'; reason: string; message: string } {
	return database.transaction((transaction) => {
		const user = findUserById(transaction, userId);
		if (user?.disabledAt !== null) {
			return { kind: 'refused', reason: 'disabled', message: DISABLED };
		}
		if (hasIdentityAt(transaction, userId, provider.id)) {
			return {
				kind: 'refused',
				reason: 'already-linked',
				message: `You have already linked an account at ${provider.name}.`
			};
		}
		if (linkedUserId(transaction, provider.id, claims.subject) !== undefined) {
			return {
				kind: 'refused',
				reason: 'subject-linked-to-another-account',
				message: `That account at ${provider.name} is linked to another BMuster account.`
			};
		}
		link(transaction, user, provider, claims.subject, ip, now);
		return { kind: 'linked' };
	});
}

function openFlow(
	cookie: string | undefined,
	secretsKey: Buffer
): z.infer<typeof flowSchema> | undefined {
	if (cookie === undefined) {
		return undefined;
	}
	try {
		return flowSchema.parse(JSON.parse(openSecret(cookie, secretsKey).toString('utf8')));
	} catch {
		return undefined;
	}
}

/**
 * The email, only when the provider says it is verified. Lower case. Microsoft Entra never
 * says either way (its accounts belong to the tenant named in the issuer), so for that kind a
 * missing value will do; `false` never does.
 */
function verifiedEmail(idToken: oidc.IDToken, kind: ProviderKind): string | undefined {
	const email = idToken['email'];
	const verified = idToken['email_verified'];
	const accepted = verified === true || (kind === 'microsoft-entra' && verified === undefined);
	return typeof email === 'string' && accepted ? email.trim().toLowerCase() : undefined;
}

function errorText(error: unknown): string {
	return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

type Resolved =
	{ kind: 'user'; user: ConsoleUser } | { kind: 'refused'; reason: string; message: string };

const NOT_INVITED =
	'You do not have an account on this BMuster server yet. Ask an admin to add you.';
const DISABLED = 'Your account on this BMuster server is turned off. Ask an admin.';

function resolveUser(
	database: AppDatabase,
	provider: ProviderForSignIn,
	claims: Claims,
	ip: string,
	now: number
): Resolved {
	return database.transaction((transaction): Resolved => {
		const linked = linkedUserId(transaction, provider.id, claims.subject);
		if (linked !== undefined) {
			const user = findUserById(transaction, linked);
			if (user?.disabledAt !== null) {
				return { kind: 'refused', reason: 'disabled', message: DISABLED };
			}
			return { kind: 'user', user: toConsoleUser(user) };
		}

		if (claims.email === undefined) {
			return {
				kind: 'refused',
				reason: 'no-verified-email',
				message: `${provider.name} did not confirm that your email address is verified, so BMuster cannot match you to an account. Ask an admin.`
			};
		}
		const existing = findUserByEmail(transaction, claims.email);
		if (existing !== undefined) {
			if (existing.disabledAt !== null) {
				return { kind: 'refused', reason: 'disabled', message: DISABLED };
			}
			if (!neverUsed(transaction, existing)) {
				return {
					kind: 'refused',
					reason: 'account-in-use',
					message: `There is already an account with your email here. Sign in as you usually do, then link ${provider.name} from Account.`
				};
			}
			link(transaction, existing, provider, claims.subject, ip, now);
			return { kind: 'user', user: toConsoleUser(existing) };
		}

		switch (provider.newPeople) {
			case 'invited':
				return { kind: 'refused', reason: 'not-invited', message: NOT_INVITED };
			case 'auto-create': {
				const created = insertUser(
					transaction,
					{
						name: claims.name ?? claims.email,
						email: claims.email,
						role: 'member',
						passwordHash: null
					},
					now
				);
				insertIdentity(transaction, created.id, provider.id, claims.subject);
				recordAudit(
					transaction,
					{
						actor: { kind: 'system' },
						kind: 'user-added',
						target: created.email,
						machineId: null,
						detail: { role: 'member', provider: provider.name, password: 'none' }
					},
					now
				);
				return { kind: 'user', user: toConsoleUser(created) };
			}
		}
	});
}

function hasIdentityAt(database: Queryable, userId: string, providerId: string): boolean {
	return (
		database
			.select({ id: userIdentities.id })
			.from(userIdentities)
			.where(and(eq(userIdentities.userId, userId), eq(userIdentities.providerId, providerId)))
			.get() !== undefined
	);
}

/** Whose account at the provider this is, by its stable subject. */
function linkedUserId(
	database: Queryable,
	providerId: string,
	subject: string
): string | undefined {
	return database
		.select({ userId: userIdentities.userId })
		.from(userIdentities)
		.where(and(eq(userIdentities.providerId, providerId), eq(userIdentities.subject, subject)))
		.get()?.userId;
}

/** Added by an admin and never signed in to by any means: someone invited to use a provider. */
function neverUsed(database: Queryable, user: UserRow): boolean {
	const identity = database
		.select({ id: userIdentities.id })
		.from(userIdentities)
		.where(eq(userIdentities.userId, user.id))
		.get();
	return user.passwordHash === null && user.lastSignInAt === null && identity === undefined;
}

function insertIdentity(
	database: Queryable,
	userId: string,
	providerId: string,
	subject: string
): void {
	database
		.insert(userIdentities)
		.values({ id: crypto.randomUUID(), userId, providerId, subject })
		.run();
}

/** Links an account that existed before, and says so in the audit log. */
function link(
	database: Queryable,
	user: UserRow,
	provider: ProviderForSignIn,
	subject: string,
	ip: string,
	now: number
): void {
	insertIdentity(database, user.id, provider.id, subject);
	recordAudit(
		database,
		{
			actor: { kind: 'user', userId: user.id },
			kind: 'provider-linked',
			target: user.email,
			machineId: null,
			detail: { provider: provider.name, subject, ip }
		},
		now
	);
}

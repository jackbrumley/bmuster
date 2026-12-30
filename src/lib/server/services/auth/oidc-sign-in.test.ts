import * as oidc from 'openid-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import {
	fakeProviderFetch,
	startFakeProvider,
	type FakeProvider
} from '#tests/helpers/fake-oidc-provider.ts';
import { changedBy, addTestUser, CLIENT, NOW, PASSWORD } from '#tests/helpers/people.ts';
import { SECRETS_KEY } from '#tests/helpers/email.ts';
import { codeFor, turnOnTwoFactor } from '#tests/helpers/two-factor.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { consoleSessions, userIdentities, users } from '../../database/schema.ts';
import type { ProviderKind } from '#lib/domain/auth/identity-provider.ts';
import type { RecheckRequest } from '#lib/schemas/auth/recheck.ts';
import { listAudit } from '../audit/audit.ts';
import { disableUser, markSignedIn, toConsoleUser, type UserRow } from '../users/users.ts';
import { openSecret, sealSecret } from '../../crypto/secret-box.ts';
import { addProvider, linkableProviders } from './identity-providers.ts';
import {
	completeOidc,
	startOidcLink,
	startOidcSignIn,
	type Discover,
	type OidcOutcome
} from './oidc-sign-in.ts';
import { proofOf } from './recent-sign-in.ts';
import { findSession, SESSION_IDLE_MS, startSession } from './sessions.ts';
import { answerCodeStep, answerSetUpStep, setUpStepKey } from './two-factor-sign-in.ts';
import { updateSettingAsSystem } from '../settings/settings.ts';

/**
 * S10 against a real (local) provider: discovery, the authorisation URL, the
 * token request with PKCE and the ID token check all run for real. The only
 * test-specific piece is `discover`, whose transport reaches the provider's
 * https URLs over plain http on 127.0.0.1.
 */
const KEY = Buffer.alloc(32, 8);
const ORIGIN = 'https://bmuster.test';

const discover: Discover = (provider) =>
	oidc.discovery(new URL(provider.issuer), provider.clientId, provider.clientSecret, undefined, {
		[oidc.customFetch]: fakeProviderFetch
	});

let fake: FakeProvider;
beforeAll(async () => {
	fake = await startFakeProvider();
});
afterAll(async () => {
	await fake.close();
});

async function setUp(
	newPeople: 'invited' | 'auto-create',
	kind: ProviderKind = 'authentik'
): Promise<{ database: AppDatabase; providerId: string }> {
	const database = testDatabase();
	const admin = await addTestUser(database, {
		email: 'admin@example.com',
		role: 'admin',
		password: null
	});
	const provider = addProvider(
		database,
		changedBy(admin.id),
		{
			name: 'Authentik',
			kind,
			issuer: fake.issuer,
			clientId: fake.clientId,
			clientSecret: fake.clientSecret,
			scopes: ['openid', 'email', 'profile'],
			newPeople,
			enabled: true
		},
		KEY,
		NOW
	);
	return { database, providerId: provider.id };
}

type Person = {
	subject: string;
	email: string | undefined;
	emailVerified: boolean | undefined;
	name: string;
};
const PRIYA: Person = {
	subject: 'priya-sub',
	email: 'Priya@Example.com',
	emailVerified: true,
	name: 'Priya N'
};

/** The flow cookie the browser brings back: as it was, gone, or sealed without the choice. */
function cookieFor(
	kind: 'kept' | 'lost' | 'without-remember',
	flowCookie: string
): string | undefined {
	switch (kind) {
		case 'kept':
			return flowCookie;
		case 'lost':
			return undefined;
		case 'without-remember': {
			const flow = JSON.parse(openSecret(flowCookie, KEY).toString('utf8')) as {
				purpose: Record<string, unknown>;
			};
			delete flow.purpose['remember'];
			return sealSecret(Buffer.from(JSON.stringify(flow), 'utf8'), KEY);
		}
	}
}

/** Start → the provider approves → callback, as a browser would go through it. */
async function signIn(
	database: AppDatabase,
	providerId: string,
	person: Person,
	options: {
		tamper: Parameters<FakeProvider['approve']>[2];
		state: 'kept' | 'changed';
		cookie: 'kept' | 'lost' | 'without-remember';
	} = { tamper: { kind: 'none' }, state: 'kept', cookie: 'kept' },
	remember = false
): Promise<{ result: OidcOutcome; authorizationUrl: URL }> {
	const started = await startOidcSignIn(
		database,
		providerId,
		{
			secretsKey: KEY,
			redirectUri: `${ORIGIN}/auth/oidc/${providerId}/callback`,
			returnTo: '/users',
			remember,
			discover
		},
		Date.now()
	);
	return comeBack(database, providerId, started, person, options, undefined);
}

/** The provider approves `person`, and the browser comes back with whoever is signed in there. */
async function comeBack(
	database: AppDatabase,
	providerId: string,
	started: Awaited<ReturnType<typeof startOidcLink>>,
	person: Person,
	options: {
		tamper: Parameters<FakeProvider['approve']>[2];
		state: 'kept' | 'changed';
		cookie: 'kept' | 'lost' | 'without-remember';
	},
	signedIn: UserRow | undefined
): Promise<{ result: OidcOutcome; authorizationUrl: URL }> {
	if (started.kind !== 'redirect') throw new Error(started.message);
	const code = fake.approve(started.authorizationUrl, person, options.tamper);
	const callback = new URL(`${ORIGIN}/auth/oidc/${providerId}/callback`);
	callback.searchParams.set('code', code);
	callback.searchParams.set(
		'state',
		options.state === 'kept' ? (started.authorizationUrl.searchParams.get('state') ?? '') : 'forged'
	);
	callback.searchParams.set('iss', fake.issuer);
	const result = await completeOidc(
		database,
		providerId,
		{
			secretsKey: KEY,
			currentUrl: callback,
			flowCookie: cookieFor(options.cookie, started.flowCookie),
			discover,
			client: CLIENT,
			signedIn: signedIn === undefined ? undefined : toConsoleUser(signedIn)
		},
		Date.now()
	);
	return { result, authorizationUrl: started.authorizationUrl };
}

describe('OpenID Connect sign-in (S10)', () => {
	it('sends the browser with PKCE (S256), state and nonce, and keeps the verifier out of the URL', async () => {
		const { database, providerId } = await setUp('invited');
		const started = await startOidcSignIn(
			database,
			providerId,
			{ secretsKey: KEY, redirectUri: `${ORIGIN}/cb`, returnTo: '/', remember: false, discover },
			NOW
		);
		if (started.kind !== 'redirect') throw new Error(started.message);
		const params = started.authorizationUrl.searchParams;
		expect(started.authorizationUrl.origin).toBe(fake.issuer);
		expect(params.get('response_type')).toBe('code');
		expect(params.get('code_challenge_method')).toBe('S256');
		expect(params.get('code_challenge')).toMatch(/^[\w-]{43}$/);
		expect(params.get('state')).not.toBeNull();
		expect(params.get('nonce')).not.toBeNull();
		expect(params.get('scope')).toBe('openid email profile');
		// The flow cookie is sealed: none of it is readable.
		expect(started.flowCookie).not.toContain(params.get('state') ?? 'x');
	});

	it('links an invited person by email on first sign-in, then by subject', async () => {
		const { database, providerId } = await setUp('invited');
		const invited = await addTestUser(database, {
			email: 'priya@example.com',
			role: 'member',
			password: null
		});
		const first = (await signIn(database, providerId, PRIYA)).result;
		if (first.kind !== 'signed-in') throw new Error(first.kind);
		expect(first.user.id).toBe(invited.id);
		expect(first.returnTo).toBe('/users');
		expect(findSession(database, first.session.token, true, Date.now())).toMatchObject({
			userId: invited.id
		});
		expect(database.select().from(userIdentities).all()).toMatchObject([
			{ userId: invited.id, subject: 'priya-sub' }
		]);

		// The provider's email changes; the subject still finds her.
		const second = (await signIn(database, providerId, { ...PRIYA, email: 'priya.n@example.com' }))
			.result;
		expect(second).toMatchObject({ kind: 'signed-in', user: { id: invited.id } });
	});

	it('never asks for a two-factor code: the provider handles it (SPEC-TWO-FACTOR TF8)', async () => {
		const { database, providerId } = await setUp('invited');
		const invited = await addTestUser(database, {
			email: 'priya@example.com',
			role: 'admin',
			password: PASSWORD
		});
		await turnOnTwoFactor(database, invited, NOW);
		updateSettingAsSystem(database, 'twoFactorSignIn', 'everyone', 'test', NOW);
		database
			.insert(userIdentities)
			.values({ id: 'linked', userId: invited.id, providerId, subject: PRIYA.subject })
			.run();
		const { result } = await signIn(database, providerId, PRIYA);
		if (result.kind !== 'signed-in') throw new Error(result.kind);
		expect(findSession(database, result.session.token, true, Date.now())).toMatchObject({
			userId: invited.id
		});
	});

	it('AS18: asks for a code after the provider when the server says so', async () => {
		const { database, providerId } = await setUp('invited');
		updateSettingAsSystem(database, 'providerTwoFactor', true, 'test', NOW);
		const ada = await addTestUser(database, {
			email: 'priya@example.com',
			role: 'admin',
			password: PASSWORD
		});
		database
			.insert(userIdentities)
			.values({ id: 'linked', userId: ada.id, providerId, subject: PRIYA.subject })
			.run();
		// Neither on nor required: the provider is enough.
		expect((await signIn(database, providerId, PRIYA)).result.kind).toBe('signed-in');

		await turnOnTwoFactor(database, ada, NOW);
		const before = database.select().from(consoleSessions).all().length;
		const { result } = await signIn(database, providerId, PRIYA, undefined, true);
		if (result.kind !== 'second-step') throw new Error(result.kind);
		expect(result).toMatchObject({ challenge: { step: 'code' }, returnTo: '/users' });
		expect(database.select().from(consoleSessions).all()).toHaveLength(before);

		const at = Date.now();
		const answered = answerCodeStep(
			database,
			SECRETS_KEY,
			result.challenge.token,
			codeFor(database, ada.id, at),
			CLIENT,
			at
		);
		if (answered.kind !== 'signed-in') throw new Error(answered.kind);
		expect(listAudit(database, 1)[0]).toMatchObject({
			kind: 'sign-in',
			detail: { method: 'Authentik and authenticator code' }
		});
		// Keep me signed in, as ticked before going to the provider.
		expect(answered.session.expiresAt.getTime() - at).toBeGreaterThan(SESSION_IDLE_MS);
	});

	it('AS18: someone it is required for, with no password, sets it up before getting in', async () => {
		const { database, providerId } = await setUp('invited');
		updateSettingAsSystem(database, 'providerTwoFactor', true, 'test', NOW);
		updateSettingAsSystem(database, 'twoFactorSignIn', 'admins', 'test', NOW);
		const ada = await addTestUser(database, {
			email: 'priya@example.com',
			role: 'admin',
			password: null
		});
		const { result } = await signIn(database, providerId, PRIYA);
		if (result.kind !== 'second-step') throw new Error(result.kind);
		expect(result.challenge.step).toBe('set-up');
		expect(database.select().from(consoleSessions).all()).toHaveLength(0);
		const at = Date.now();
		expect(setUpStepKey(database, SECRETS_KEY, result.challenge.token, at).kind).toBe('key');
		const answered = await answerSetUpStep(
			database,
			SECRETS_KEY,
			result.challenge.token,
			codeFor(database, ada.id, at),
			CLIENT,
			at
		);
		expect(answered.kind).toBe('signed-in');
		// From then on a security check asks for a code, not a fresh sign-in.
		expect(proofOf(database, ada.id)).toBe('code');
	});

	it('refuses someone not invited when the provider is invite-only', async () => {
		const { database, providerId } = await setUp('invited');
		expect((await signIn(database, providerId, PRIYA)).result).toMatchObject({
			kind: 'refused',
			reason: 'not-invited'
		});
		expect(database.select().from(users).all()).toHaveLength(1);
	});

	it('creates a member with no password in auto-create mode', async () => {
		const { database, providerId } = await setUp('auto-create');
		const { result } = await signIn(database, providerId, PRIYA);
		expect(result).toMatchObject({
			kind: 'signed-in',
			user: { role: 'member', email: 'priya@example.com', name: 'Priya N' }
		});
		const row = database
			.select()
			.from(users)
			.all()
			.find((user) => user.email === 'priya@example.com');
		expect(row?.passwordHash).toBeNull();
	});

	it('never links by an unverified email', async () => {
		const { database, providerId } = await setUp('invited');
		await addTestUser(database, { email: 'priya@example.com', role: 'admin', password: null });
		expect(
			(await signIn(database, providerId, { ...PRIYA, emailVerified: false })).result
		).toMatchObject({
			kind: 'refused',
			reason: 'no-verified-email'
		});
	});

	it('refuses an ID token not signed with the provider’s keys', async () => {
		const { database, providerId } = await setUp('auto-create');
		const { result } = await signIn(database, providerId, PRIYA, {
			tamper: { kind: 'other-key' },
			state: 'kept',
			cookie: 'kept'
		});
		expect(result).toMatchObject({ kind: 'refused' });
		expect(result.kind === 'refused' ? result.reason : '').toContain('token-check-failed');
	});

	it('refuses a wrong nonce, a forged state, or a missing flow cookie', async () => {
		const { database, providerId } = await setUp('auto-create');
		for (const options of [
			{ tamper: { kind: 'wrong-nonce' }, state: 'kept', cookie: 'kept' },
			{ tamper: { kind: 'none' }, state: 'changed', cookie: 'kept' },
			{ tamper: { kind: 'none' }, state: 'kept', cookie: 'lost' }
		] as const) {
			const { result } = await signIn(database, providerId, PRIYA, options);
			expect(result.kind, JSON.stringify(options)).toBe('refused');
		}
		expect(database.select().from(users).all()).toHaveLength(1);
	});

	it.each([true, false])(
		'PS7: Keep me signed in travels in the sealed flow cookie to the session (%s)',
		async (remember) => {
			const { database, providerId } = await setUp('auto-create');
			const { result, authorizationUrl } = await signIn(
				database,
				providerId,
				PRIYA,
				undefined,
				remember
			);
			expect(result.kind).toBe('signed-in');
			expect(authorizationUrl.toString()).not.toContain('remember');
			const rows = database.select().from(consoleSessions).all();
			expect(rows.map((row) => row.remembered)).toEqual([remember]);
		}
	);

	it('PS7: a flow cookie that does not say the choice is refused', async () => {
		const { database, providerId } = await setUp('auto-create');
		const { result } = await signIn(database, providerId, PRIYA, {
			tamper: { kind: 'none' },
			state: 'kept',
			cookie: 'without-remember'
		});
		expect(result).toMatchObject({ kind: 'refused', reason: 'flow-missing-or-expired' });
	});
});

const PLAIN = { tamper: { kind: 'none' }, state: 'kept', cookie: 'kept' } as const;

describe('which accounts a provider links by email (SPEC-PHONE-SESSIONS part G)', () => {
	const priya = (database: AppDatabase, role: 'admin' | 'member', password: string | null) =>
		addTestUser(database, { email: 'priya@example.com', role, password });

	it.each(['admin', 'member'] as const)(
		'PS20: an %s account in use is refused: a password, an earlier sign-in or another provider',
		async (role) => {
			for (const used of ['password', 'signed-in', 'other-provider'] as const) {
				const { database, providerId } = await setUp('auto-create');
				const user = await priya(database, role, used === 'password' ? PASSWORD : null);
				if (used === 'signed-in') markSignedIn(database, user.id, NOW);
				if (used === 'other-provider') {
					const other = addProvider(
						database,
						changedBy(user.id),
						{
							name: 'Other',
							kind: 'generic-oidc',
							issuer: 'https://other.example.com',
							clientId: 'other',
							clientSecret: 'other',
							scopes: ['openid'],
							newPeople: 'invited',
							enabled: true
						},
						KEY,
						NOW
					);
					database
						.insert(userIdentities)
						.values({ id: 'other', userId: user.id, providerId: other.id, subject: 'x' })
						.run();
				}
				const before = database.select().from(userIdentities).all();
				const { result } = await signIn(database, providerId, PRIYA);
				expect(result, used).toMatchObject({ kind: 'refused', reason: 'account-in-use' });
				expect(result.kind === 'refused' ? result.message : '').toContain('Account');
				expect(database.select().from(userIdentities).all()).toEqual(before);
				expect(database.select().from(consoleSessions).all()).toEqual([]);
			}
		}
	);

	it('PS20: a never-used account is linked, and the link is audited', async () => {
		const { database, providerId } = await setUp('invited');
		const user = await priya(database, 'admin', null);
		expect((await signIn(database, providerId, PRIYA)).result.kind).toBe('signed-in');
		expect(listAudit(database, 20).find((entry) => entry.kind === 'provider-linked')).toMatchObject(
			{ actorUserId: user.id, target: 'priya@example.com', detail: { provider: 'Authentik' } }
		);
	});

	it.each([
		{ kind: 'authentik', emailVerified: undefined, outcome: 'refused' },
		{ kind: 'generic-oidc', emailVerified: undefined, outcome: 'refused' },
		{ kind: 'microsoft-entra', emailVerified: undefined, outcome: 'signed-in' },
		{ kind: 'microsoft-entra', emailVerified: false, outcome: 'refused' },
		{ kind: 'microsoft-entra', emailVerified: true, outcome: 'signed-in' },
		{ kind: 'generic-oidc', emailVerified: true, outcome: 'signed-in' }
	] as const)(
		'PS20: $kind with email_verified $emailVerified: $outcome',
		async ({ kind, emailVerified, outcome }) => {
			for (const newPeople of ['invited', 'auto-create'] as const) {
				const { database, providerId } = await setUp(newPeople, kind);
				if (newPeople === 'invited') await priya(database, 'member', null);
				const { result } = await signIn(database, providerId, { ...PRIYA, emailVerified });
				expect(result.kind, newPeople).toBe(outcome);
				if (result.kind === 'refused') expect(result.reason).toBe('no-verified-email');
			}
		}
	);

	it('PS20: someone already linked signs in whatever the provider says of the email', async () => {
		const { database, providerId } = await setUp('invited');
		await priya(database, 'member', null);
		await signIn(database, providerId, PRIYA);
		const again = await signIn(database, providerId, { ...PRIYA, emailVerified: undefined });
		expect(again.result.kind).toBe('signed-in');
	});
});

describe('linking a provider from Account (SPEC-PHONE-SESSIONS part G)', () => {
	const MINUTE = 60_000;
	/** At the provider the person may have another email: the subject is what is linked. */
	const AT_PROVIDER: Person = { ...PRIYA, email: 'p.n@elsewhere.example', emailVerified: false };

	async function setUpLink(signedInAgoMs = 0) {
		const made = await setUp('invited');
		const user = await addTestUser(made.database, {
			email: 'priya@example.com',
			role: 'admin',
			password: PASSWORD
		});
		const { token } = startSession(
			made.database,
			user.id,
			false,
			CLIENT,
			Date.now() - signedInAgoMs
		);
		const start = (recheck: RecheckRequest = { kind: 'none' }) =>
			startOidcLink(
				made.database,
				made.providerId,
				{
					secretsKey: KEY,
					redirectUri: `${ORIGIN}/auth/oidc/${made.providerId}/callback`,
					discover,
					person: { user: toConsoleUser(user), sessionToken: token, ip: CLIENT.ip, recheck }
				},
				Date.now()
			);
		return { ...made, user, start };
	}

	it('PS21: links the account at the provider for the person who started it', async () => {
		const { database, providerId, user, start } = await setUpLink();
		expect(linkableProviders(database, user.id)).toEqual([{ id: providerId, name: 'Authentik' }]);
		const started = await start();
		const { result, authorizationUrl } = await comeBack(
			database,
			providerId,
			started,
			AT_PROVIDER,
			PLAIN,
			user
		);
		expect(result).toEqual({ kind: 'linked' });
		expect(authorizationUrl.toString()).not.toContain(user.id);
		expect(database.select().from(userIdentities).all()).toMatchObject([
			{ userId: user.id, providerId, subject: 'priya-sub' }
		]);
		// No new console session, and nothing left to link.
		expect(database.select().from(consoleSessions).all()).toHaveLength(1);
		expect(linkableProviders(database, user.id)).toEqual([]);
		expect(await start()).toMatchObject({ kind: 'refused', status: 409 });
		expect(listAudit(database, 1)[0]).toMatchObject({
			kind: 'provider-linked',
			actorUserId: user.id,
			target: user.email,
			detail: { provider: 'Authentik', ip: CLIENT.ip }
		});
		// From now on the provider signs them in.
		expect((await signIn(database, providerId, AT_PROVIDER)).result).toMatchObject({
			kind: 'signed-in',
			user: { id: user.id }
		});
	});

	it('PS21: refused when nobody, someone else or a disabled person comes back', async () => {
		for (const who of ['nobody', 'someone-else', 'disabled'] as const) {
			const { database, providerId, user, start } = await setUpLink();
			const other = await addTestUser(database, {
				email: 'other@example.com',
				role: 'admin',
				password: null
			});
			const started = await start();
			if (who === 'disabled') disableUser(database, changedBy(other.id), user.id, Date.now());
			const signedIn = { nobody: undefined, 'someone-else': other, disabled: user }[who];
			const { result } = await comeBack(
				database,
				providerId,
				started,
				AT_PROVIDER,
				PLAIN,
				signedIn
			);
			expect(result, who).toMatchObject({ kind: 'refused', purpose: 'link' });
			expect(database.select().from(userIdentities).all()).toEqual([]);
			expect(listAudit(database, 1)[0]).toMatchObject({
				kind: 'provider-link-refused',
				actorUserId: signedIn?.id ?? null
			});
		}
	});

	it('PS21: a subject linked to another account is refused, and stays theirs', async () => {
		const { database, providerId, user, start } = await setUpLink();
		const other = await addTestUser(database, {
			email: 'other@example.com',
			role: 'member',
			password: null
		});
		const identity = { id: 'theirs', userId: other.id, providerId, subject: 'priya-sub' };
		database.insert(userIdentities).values(identity).run();
		const { result } = await comeBack(
			database,
			providerId,
			await start(),
			AT_PROVIDER,
			PLAIN,
			user
		);
		expect(result).toMatchObject({ kind: 'refused', purpose: 'link' });
		expect(database.select().from(userIdentities).all()).toEqual([identity]);
	});

	it('PS21: needs a sign-in checked in the last 10 minutes, and wrong answers count', async () => {
		const { database, start } = await setUpLink(11 * MINUTE);
		expect(await start()).toMatchObject({ kind: 'recheck', status: 403 });
		for (let attempt = 0; attempt < 5; attempt += 1) {
			expect(await start({ kind: 'password', password: 'wrong' })).toMatchObject({ status: 403 });
		}
		expect(await start({ kind: 'password', password: PASSWORD })).toMatchObject({ status: 429 });
		expect(database.select().from(userIdentities).all()).toEqual([]);

		const fresh = await setUpLink(11 * MINUTE);
		const started = await fresh.start({ kind: 'password', password: PASSWORD });
		expect(started.kind).toBe('redirect');
	});

	it('PS21: a forged state, a wrong signature or a lost cookie links nothing', async () => {
		for (const options of [
			{ ...PLAIN, state: 'changed' },
			{ ...PLAIN, tamper: { kind: 'other-key' } },
			{ ...PLAIN, cookie: 'lost' }
		] as const) {
			const { database, providerId, user, start } = await setUpLink();
			const { result } = await comeBack(
				database,
				providerId,
				await start(),
				AT_PROVIDER,
				options,
				user
			);
			expect(result.kind).toBe('refused');
			expect(database.select().from(userIdentities).all()).toEqual([]);
		}
	});

	it('PS21: a sign-in flow never links the account that is signed in', async () => {
		const { database, providerId, user } = await setUpLink();
		const started = await startOidcSignIn(
			database,
			providerId,
			{
				secretsKey: KEY,
				redirectUri: `${ORIGIN}/auth/oidc/${providerId}/callback`,
				returnTo: '/',
				remember: false,
				discover
			},
			Date.now()
		);
		const { result } = await comeBack(database, providerId, started, PRIYA, PLAIN, user);
		expect(result).toMatchObject({ kind: 'refused', purpose: 'sign-in' });
		expect(database.select().from(userIdentities).all()).toEqual([]);
	});
});

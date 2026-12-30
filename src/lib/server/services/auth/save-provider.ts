import { providerMoved, type IdentityProviderView } from '#lib/domain/auth/identity-provider.ts';
import type { AppDatabase } from '../../database/connection.ts';
import type { ChangedBy } from '../notifications/security-alerts.ts';
import {
	addProvider,
	providerForSignIn,
	updateProvider,
	type ProviderChange,
	type ProviderFields,
	type SecretChange
} from './identity-providers.ts';
import type { Discover } from './oidc-sign-in.ts';

/**
 * Saving a sign-in provider from the console (SPEC-ADMIN-SAFETY part 3): while its sign-in button
 * is on, BMuster first fetches the provider's own description, as sign-in does, and refuses to
 * save an address that does not work. With the button off it saves, so a provider can be
 * prepared before it answers.
 */
type Options = { secretsKey: Buffer; discover: Discover };

export async function saveNewProvider(
	database: AppDatabase,
	by: ChangedBy,
	fields: ProviderFields & { clientSecret: string },
	options: Options,
	now: number
): Promise<
	{ kind: 'done'; provider: IdentityProviderView } | { kind: 'refused'; message: string }
> {
	const problem = await addressProblem(fields, options.discover);
	return problem === undefined
		? { kind: 'done', provider: addProvider(database, by, fields, options.secretsKey, now) }
		: { kind: 'refused', message: problem };
}

export async function saveProvider(
	database: AppDatabase,
	by: ChangedBy,
	id: string,
	fields: ProviderFields & { clientSecret: SecretChange },
	options: Options,
	now: number
): Promise<ProviderChange> {
	const saved = providerForSignIn(database, id, options.secretsKey);
	if (saved === undefined) {
		return { kind: 'not-found' };
	}
	const secret = fields.clientSecret;
	// A saved secret is not used with a new address: `updateProvider` refuses that below.
	if (secret.kind === 'replace' || !providerMoved(saved, fields)) {
		const clientSecret = secret.kind === 'replace' ? secret.value : saved.clientSecret;
		const problem = await addressProblem({ ...fields, clientSecret }, options.discover);
		if (problem !== undefined) {
			return { kind: 'refused', message: problem };
		}
	}
	return updateProvider(database, by, id, fields, options.secretsKey, now);
}

async function addressProblem(
	provider: ProviderFields & { clientSecret: string },
	discover: Discover
): Promise<string | undefined> {
	if (!provider.enabled) {
		return undefined;
	}
	try {
		await discover(provider);
		return undefined;
	} catch (error) {
		return `Not saved: ${reasonFor(error, new URL(provider.issuer).host)} Correct the issuer URL, or turn the sign-in button off to save it anyway.`;
	}
}

/** Why discovery failed, for the admin. It never repeats what the address sent back. */
function reasonFor(error: unknown, host: string): string {
	const codes = codesOf(error);
	if (codes.includes('ENOTFOUND') || codes.includes('EAI_AGAIN')) {
		return `this server cannot find ${host}.`;
	}
	if (codes.includes('OAUTH_JSON_ATTRIBUTE_COMPARISON_FAILED')) {
		return `${host} answered as a different issuer. Copy the issuer URL exactly, with or without the last slash.`;
	}
	if (codes.some((code) => code.startsWith('OAUTH_'))) {
		return `${host} answered, but not as a sign-in provider at that address.`;
	}
	if (codes.some((code) => /CERT|SELF_SIGNED|UNABLE_TO_/.test(code))) {
		return `this server does not trust the certificate of ${host}.`;
	}
	return `${host} did not answer this server.`;
}

/** The error codes in an error and what caused it: fetch and openid-client wrap the real one. */
function codesOf(error: unknown): string[] {
	const codes: string[] = [];
	let current = error;
	for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
		if ('code' in current && typeof current.code === 'string') {
			codes.push(current.code);
		}
		current = current.cause;
	}
	return codes;
}

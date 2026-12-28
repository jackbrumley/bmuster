import { describe, expect, it } from 'vitest';
import {
	createProviderRequestSchema,
	updateProviderRequestSchema
} from '#lib/schemas/auth/identity-providers.ts';
import { providerPreset, SECRET_NEEDED_AGAIN } from '#lib/domain/auth/identity-provider.ts';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import { changedBy, addTestUser, NOW } from '#tests/helpers/people.ts';
import { identityProviders } from '../../database/schema.ts';
import { listAudit } from '../audit/audit.ts';
import {
	addProvider,
	deleteProvider,
	listProviders,
	providerForSignIn,
	signInProviders,
	updateProvider
} from './identity-providers.ts';

const KEY = Buffer.alloc(32, 3);
const SECRET = 'super-secret-client-value';

const ENTRA = {
	name: 'Microsoft 365',
	kind: 'microsoft-entra' as const,
	issuer: 'https://login.microsoftonline.com/00000000-0000-0000-0000-000000000000/v2.0',
	clientId: 'bmuster-client',
	clientSecret: SECRET,
	scopes: ['openid', 'email', 'profile'],
	newPeople: 'invited' as const,
	enabled: true
};

describe('identity providers (S9)', () => {
	it('has presets for Microsoft 365 and Authentik, and a generic form', () => {
		expect(providerPreset('microsoft-entra').issuerPlaceholder).toContain(
			'login.microsoftonline.com'
		);
		expect(providerPreset('authentik').issuerPlaceholder).toContain('/application/o/');
		expect(providerPreset('generic-oidc').name).toBe('');
	});

	it('takes issuer, client id, secret and new-people mode, checked by the shared schema', () => {
		expect(createProviderRequestSchema.safeParse(ENTRA).success).toBe(true);
		expect(
			createProviderRequestSchema.safeParse({ ...ENTRA, issuer: 'http://insecure.example' }).success
		).toBe(false);
		expect(createProviderRequestSchema.safeParse({ ...ENTRA, scopes: ['email'] }).success).toBe(
			false
		);
		expect(createProviderRequestSchema.safeParse({ ...ENTRA, newPeople: 'everyone' }).success).toBe(
			false
		);
		expect(
			updateProviderRequestSchema.safeParse({ ...ENTRA, clientSecret: { kind: 'keep' } }).success
		).toBe(true);
	});

	it('encrypts the client secret and never shows it', async () => {
		const database = testDatabase();
		const admin = await addTestUser(database, {
			email: 'a@example.com',
			role: 'admin',
			password: null
		});
		const view = addProvider(database, changedBy(admin.id), ENTRA, KEY, NOW);
		expect(view).toMatchObject({
			name: 'Microsoft 365',
			hasClientSecret: true,
			newPeople: 'invited'
		});
		expect(JSON.stringify(view)).not.toContain(SECRET);
		expect(JSON.stringify(listProviders(database))).not.toContain(SECRET);
		expect(JSON.stringify(database.select().from(identityProviders).all())).not.toContain(SECRET);
		expect(JSON.stringify(listAudit(database, 10))).not.toContain(SECRET);
		expect(providerForSignIn(database, view.id, KEY)?.clientSecret).toBe(SECRET);
		expect(() => providerForSignIn(database, view.id, Buffer.alloc(32, 4))).toThrow();
	});

	it('keeps the secret on edit unless a new one is sent', async () => {
		const database = testDatabase();
		const admin = await addTestUser(database, {
			email: 'a@example.com',
			role: 'admin',
			password: null
		});
		const { id } = addProvider(database, changedBy(admin.id), ENTRA, KEY, NOW);
		updateProvider(
			database,
			changedBy(admin.id),
			id,
			{ ...ENTRA, name: 'Office', clientSecret: { kind: 'keep' } },
			KEY,
			NOW
		);
		expect(providerForSignIn(database, id, KEY)).toMatchObject({
			name: 'Office',
			clientSecret: SECRET
		});
		updateProvider(
			database,
			changedBy(admin.id),
			id,
			{ ...ENTRA, newPeople: 'auto-create', clientSecret: { kind: 'replace', value: 'rotated' } },
			KEY,
			NOW
		);
		expect(providerForSignIn(database, id, KEY)).toMatchObject({
			clientSecret: 'rotated',
			newPeople: 'auto-create'
		});
	});

	it('shows only enabled providers on the sign-in page, and can be deleted', async () => {
		const database = testDatabase();
		const admin = await addTestUser(database, {
			email: 'a@example.com',
			role: 'admin',
			password: null
		});
		const on = addProvider(database, changedBy(admin.id), ENTRA, KEY, NOW);
		addProvider(
			database,
			changedBy(admin.id),
			{ ...ENTRA, name: 'Authentik', kind: 'authentik', enabled: false },
			KEY,
			NOW
		);
		expect(signInProviders(database)).toEqual([
			{ id: on.id, name: 'Microsoft 365', kind: 'microsoft-entra' }
		]);
		expect(deleteProvider(database, changedBy(admin.id), on.id, NOW)).toBe(true);
		expect(deleteProvider(database, changedBy(admin.id), on.id, NOW)).toBe(false);
		expect(listProviders(database).map((provider) => provider.name)).toEqual(['Authentik']);
	});
});

describe('a saved client secret stays with its provider (SPEC-SECURITY-HARDENING A1)', () => {
	it.each([
		['issuer', { issuer: 'https://login.attacker.example' }],
		['client id', { clientId: 'another-client' }]
	])('SH1: a changed %s needs the secret typed again', async (_what, change) => {
		const database = testDatabase();
		const admin = await addTestUser(database, {
			email: 'ada@example.com',
			role: 'admin',
			password: null
		});
		const by = changedBy(admin.id);
		const fields = {
			name: 'Authentik',
			kind: 'authentik' as const,
			issuer: 'https://auth.example.com/application/o/bmuster/',
			clientId: 'bmuster',
			scopes: ['openid'],
			newPeople: 'invited' as const,
			enabled: true
		};
		const { id } = addProvider(database, by, { ...fields, clientSecret: 'first-secret' }, KEY, NOW);
		const row = () => database.select().from(identityProviders).get();
		const before = row();
		expect(
			updateProvider(
				database,
				by,
				id,
				{ ...fields, ...change, clientSecret: { kind: 'keep' } },
				KEY,
				NOW
			)
		).toEqual({ kind: 'refused', message: SECRET_NEEDED_AGAIN });
		expect(row()).toEqual(before);
		expect(
			updateProvider(
				database,
				by,
				id,
				{ ...fields, ...change, clientSecret: { kind: 'replace', value: 'second-secret' } },
				KEY,
				NOW
			)
		).toMatchObject({ kind: 'done', provider: change });
		expect(row()?.clientSecretSealed).not.toBe(before?.clientSecretSealed);
		// Anything else changes with the secret kept.
		expect(
			updateProvider(
				database,
				by,
				id,
				{ ...fields, ...change, name: 'Work', clientSecret: { kind: 'keep' } },
				KEY,
				NOW
			)
		).toMatchObject({ kind: 'done', provider: { name: 'Work', hasClientSecret: true } });
	});
});

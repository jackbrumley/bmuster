import * as oidc from 'openid-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SECRET_NEEDED_AGAIN } from '#lib/domain/auth/identity-provider.ts';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import {
	fakeProviderFetch,
	startFakeProvider,
	type FakeProvider
} from '#tests/helpers/fake-oidc-provider.ts';
import { addTestUser, changedBy, NOW, PASSWORD } from '#tests/helpers/people.ts';
import { userIdentities } from '../../database/schema.ts';
import { disableUser } from '../users/users.ts';
import { listProviders, onlyWayIn } from './identity-providers.ts';
import { discoverProvider, type Discover } from './oidc-sign-in.ts';
import { saveNewProvider, saveProvider } from './save-provider.ts';

/** Saving a provider checks its address while its button is on (SPEC-ADMIN-SAFETY part 3). */
const KEY = Buffer.alloc(32, 5);

const discover: Discover = (provider) =>
	oidc.discovery(new URL(provider.issuer), provider.clientId, provider.clientSecret, undefined, {
		[oidc.customFetch]: fakeProviderFetch
	});
const OPTIONS = { secretsKey: KEY, discover };

let fake: FakeProvider;
beforeAll(async () => {
	fake = await startFakeProvider();
});
afterAll(async () => {
	await fake.close();
});

async function setUp() {
	const database = testDatabase();
	const admin = await addTestUser(database, {
		email: 'ada@example.com',
		role: 'admin',
		password: PASSWORD
	});
	const fields = {
		name: 'Work',
		kind: 'generic-oidc' as const,
		issuer: fake.issuer,
		clientId: fake.clientId,
		clientSecret: fake.clientSecret,
		scopes: ['openid'],
		newPeople: 'invited' as const,
		enabled: true
	};
	return { database, by: changedBy(admin.id), fields };
}

describe('saving a sign-in provider', () => {
	it('AS6: an address that works is saved', async () => {
		const { database, by, fields } = await setUp();
		expect(await saveNewProvider(database, by, fields, OPTIONS, NOW)).toMatchObject({
			kind: 'done',
			provider: { name: 'Work' }
		});
	});

	it('AS6: one that is no provider is refused with the reason, and saved with the button off', async () => {
		const { database, by, fields } = await setUp();
		const wrong = { ...fields, issuer: `${fake.issuer}/another-path` };
		const refused = await saveNewProvider(database, by, wrong, OPTIONS, NOW);
		expect(refused).toMatchObject({
			kind: 'refused',
			message: expect.stringContaining('not as a sign-in provider at that address') as unknown
		});
		expect(listProviders(database)).toEqual([]);
		const off = await saveNewProvider(database, by, { ...wrong, enabled: false }, OPTIONS, NOW);
		expect(off.kind).toBe('done');
	});

	it('AS6: the reason says when the address is another issuer, unknown, or silent', async () => {
		const { database, by, fields } = await setUp();
		const messageFor = async (issuer: string, find: Discover) => {
			const saved = await saveNewProvider(
				database,
				by,
				{ ...fields, issuer },
				{ secretsKey: KEY, discover: find },
				NOW
			);
			return saved.kind === 'refused' ? saved.message : 'saved';
		};
		const elsewhere = fake.issuer.replace('127.0.0.1', 'localhost');
		expect(await messageFor(elsewhere, discover)).toContain('answered as a different issuer');
		expect(await messageFor('https://nothing.invalid', discoverProvider)).toContain(
			'cannot find nothing.invalid'
		);
		expect(await messageFor('https://127.0.0.1:1', discoverProvider)).toContain(
			'127.0.0.1:1 did not answer'
		);
	});

	it('AS6: a change is checked too, and nothing is saved when the address fails', async () => {
		const { database, by, fields } = await setUp();
		const added = await saveNewProvider(database, by, fields, OPTIONS, NOW);
		if (added.kind !== 'done') throw new Error(added.message);
		const { id } = added.provider;
		const change = (
			issuer: string,
			clientSecret: Parameters<typeof saveProvider>[3]['clientSecret']
		) => saveProvider(database, by, id, { ...fields, issuer, clientSecret }, OPTIONS, NOW);
		const wrong = `${fake.issuer}/another-path`;
		expect(await change(fake.issuer, { kind: 'keep' })).toMatchObject({ kind: 'done' });
		expect(await change(wrong, { kind: 'replace', value: 'typed' })).toMatchObject({
			kind: 'refused'
		});
		expect(await change(wrong, { kind: 'keep' })).toEqual({
			kind: 'refused',
			message: SECRET_NEEDED_AGAIN
		});
		expect(listProviders(database).map((provider) => provider.issuer)).toEqual([fake.issuer]);
	});
});

describe('who a provider is the only way in for', () => {
	it('AS7: linked, enabled, with no password and no other enabled provider', async () => {
		const { database, by, fields } = await setUp();
		const add = async (name: string, enabled: boolean) => {
			const saved = await saveNewProvider(database, by, { ...fields, name, enabled }, OPTIONS, NOW);
			if (saved.kind !== 'done') throw new Error(saved.message);
			return saved.provider.id;
		};
		const [work, second, off] = [
			await add('Work', true),
			await add('Two', true),
			await add('Off', false)
		];
		const link = async (name: string, password: string | null, providers: string[]) => {
			const user = await addTestUser(database, {
				email: `${name}@example.com`,
				role: 'member',
				password
			});
			for (const providerId of providers) {
				database
					.insert(userIdentities)
					.values({ id: crypto.randomUUID(), userId: user.id, providerId, subject: name })
					.run();
			}
			return user;
		};
		const only = await link('only', null, [work]);
		const offToo = await link('off-too', null, [work, off]);
		await link('password', PASSWORD, [work]);
		await link('both', null, [work, second]);
		const gone = await link('disabled', null, [work]);
		disableUser(database, by, gone.id, NOW);
		const names = onlyWayIn(database);
		expect(names[work]?.toSorted()).toEqual([offToo.name, only.name].toSorted());
		expect(names[second]).toEqual([]);
		expect(names[off]).toBeUndefined();
	});
});

import { describe, expect, it } from 'vitest';
import type { SettingKey } from '#lib/domain/settings/settings-definitions.ts';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import { addTestUser, changedBy, NOW, PASSWORD } from '#tests/helpers/people.ts';
import { turnOnTwoFactor } from '#tests/helpers/two-factor.ts';
import { addProvider } from '../auth/identity-providers.ts';
import { updateSetting } from '../settings/settings.ts';
import { disableUser } from '../users/users.ts';
import { securityFacts } from './security-facts.ts';

const PROVIDER = {
	name: 'Authentik',
	kind: 'authentik' as const,
	issuer: 'https://auth.example.test/',
	clientId: 'bmuster',
	clientSecret: 'a-secret-for-tests',
	scopes: ['openid'],
	newPeople: 'invited' as const,
	enabled: true
};

describe('the facts Status goes by (SPEC-SECURITY-TAB ST2)', () => {
	it('ST2: a server that was never changed', () => {
		expect(securityFacts(testDatabase())).toEqual({
			twoFactorPolicy: 'off',
			adminsWithoutTwoFactor: [],
			providers: [],
			providerTwoFactor: false,
			email: { kind: 'off' },
			emailDelivery: { kind: 'untested' },
			alertsOff: [],
			addressBlocking: 'watch',
			riskyActions: 'watch'
		});
	});

	it('ST2: names admins who could set two-factor up and have not', async () => {
		const database = testDatabase();
		const add = (name: string, role: 'admin' | 'member', password: string | null) =>
			addTestUser(database, { email: `${name}@example.com`, role, password });
		const ready = await add('ready', 'admin', PASSWORD);
		await turnOnTwoFactor(database, ready, NOW);
		await add('waiting', 'admin', PASSWORD);
		await add('provider-only', 'admin', null);
		await add('member', 'member', PASSWORD);
		const gone = await add('gone', 'admin', PASSWORD);
		expect(disableUser(database, changedBy(ready.id), gone.id, NOW).kind).toBe('done');
		expect(securityFacts(database).adminsWithoutTwoFactor).toEqual(['waiting']);

		updateSetting(database, ready.id, 'providerTwoFactor', true, NOW);
		expect([...securityFacts(database).adminsWithoutTwoFactor].sort()).toEqual([
			'provider-only',
			'waiting'
		]);
	});

	it('ST2: lists only providers that are on, and the alerts that are off', () => {
		const database = testDatabase();
		const key = Buffer.alloc(32, 3);
		addProvider(database, changedBy('admin-id'), PROVIDER, key, NOW);
		addProvider(
			database,
			changedBy('admin-id'),
			{ ...PROVIDER, name: 'Off', enabled: false },
			key,
			NOW
		);
		const change = (setting: SettingKey, value: unknown) =>
			updateSetting(database, 'admin-id', setting, value, NOW);
		change('alertNewDevice', false);
		change('addressBlocking', 'off');
		expect(securityFacts(database)).toMatchObject({
			providers: ['Authentik'],
			alertsOff: ['Alert: a sign-in from a new device'],
			addressBlocking: 'off'
		});
	});
});

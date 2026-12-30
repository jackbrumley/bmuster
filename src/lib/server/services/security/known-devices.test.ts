import { describe, expect, it } from 'vitest';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import { addTestUser, CLIENT, NOW } from '#tests/helpers/people.ts';
import { knownDevices, securityAlerts } from '../../database/schema.ts';
import { listAudit } from '../audit/audit.ts';
import { hasNewDevice, rememberDevice } from './known-devices.ts';

describe('new devices (SPEC-SECURITY-TAB 6)', () => {
	it('ST12: the first and a known device say nothing; a new one is recorded and told', async () => {
		const database = testDatabase();
		await addTestUser(database, { email: 'ada@example.com', role: 'admin', password: null });
		const person = await addTestUser(database, {
			email: 'bo@example.com',
			role: 'member',
			password: null
		});
		const first = rememberDevice(database, person.id, undefined, CLIENT, NOW);
		expect(rememberDevice(database, person.id, first, CLIENT, NOW + 1)).toBe(first);
		expect(database.select().from(securityAlerts).all()).toEqual([]);
		expect(hasNewDevice(database, person.id, 60_000, NOW + 2)).toBe(false);

		const second = rememberDevice(database, person.id, 'made up', CLIENT, NOW + 2);
		expect(second).not.toBe('made up');
		expect(database.select().from(securityAlerts).all()).toMatchObject([
			{ summary: 'bo signed in with a new device.', madeBy: 'someone from 192.0.2.10' }
		]);
		expect(listAudit(database, 10).some((entry) => entry.kind === 'new-device')).toBe(true);
		expect(hasNewDevice(database, person.id, 60_000, NOW + 3)).toBe(true);
		expect(hasNewDevice(database, person.id, 60_000, NOW + 90_000)).toBe(false);
	});

	it('ST12: keeps only a hash, and no more than 30 devices', async () => {
		const database = testDatabase();
		const person = await addTestUser(database, {
			email: 'bo@example.com',
			role: 'member',
			password: null
		});
		const tokens = Array.from({ length: 40 }, (_, at) =>
			rememberDevice(database, person.id, undefined, CLIENT, NOW + at)
		);
		const rows = database.select().from(knownDevices).all();
		expect(rows).toHaveLength(30);
		expect(JSON.stringify(rows)).not.toContain(tokens.at(-1));
	});
});

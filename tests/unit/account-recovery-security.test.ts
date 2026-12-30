import { describe, expect, it } from 'vitest';
import type { AppDatabase } from '#lib/server/database/connection.ts';
import { listAudit } from '#lib/server/services/audit/audit.ts';
import { addressActivity } from '#lib/server/services/security/address-rules.ts';
import { getSetting, updateSettingAsSystem } from '#lib/server/services/settings/settings.ts';
import { pauseAccount } from '#lib/server/services/users/account-pause.ts';
import { findUserById, isPaused } from '#lib/server/services/users/users.ts';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import { addTestUser, NOW, PASSWORD } from '#tests/helpers/people.ts';
import { runAccountRecovery } from '../../scripts/account-recovery/cli.ts';

/** The server commands for address blocking and paused accounts, run on `database`. */
async function command(database: AppDatabase, ...argv: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = await runAccountRecovery(
		argv,
		() => database,
		{
			secretsKey: Buffer.alloc(32, 1),
			restart: 'restart it',
			localNetworkModeAtFirstRun: false
		},
		{ out: (line) => out.push(line), err: (line) => err.push(line) },
		NOW
	);
	return { code, out: out.join('\n'), err: err.join('\n') };
}

const kinds = (database: AppDatabase) => listAudit(database, 20).map((entry) => entry.kind);

describe('address blocking from the server (SPEC-SECURITY-TAB ST10)', () => {
	it('ST10: allows an address, shows it, and turns blocking off', async () => {
		const database = testDatabase();
		updateSettingAsSystem(database, 'addressBlocking', 'on', 'test', NOW);
		expect((await command(database, 'blocking', 'status')).out).toContain(
			'Address blocking: on\n  No address is blocked'
		);
		expect(await command(database, 'blocking', 'allow', '203.0.113.9')).toMatchObject({ code: 0 });
		expect(addressActivity(database, NOW).rules).toEqual([
			{ range: '203.0.113.9', action: 'allow' }
		]);
		expect((await command(database, 'blocking', 'status')).out).toContain(
			'203.0.113.9  always allowed'
		);
		expect(await command(database, 'blocking', 'off')).toMatchObject({ code: 0 });
		expect(getSetting(database, 'addressBlocking')).toBe('off');
	});

	it('ST10: says what is wrong and changes nothing', async () => {
		const database = testDatabase();
		for (const argv of [
			['blocking'],
			['blocking', 'allow'],
			['blocking', 'allow', 'everyone'],
			['blocking', 'off', 'now']
		]) {
			const { code, err } = await command(database, ...argv);
			expect(code, argv.join(' ')).toBe(1);
			expect(err).toContain('bmuster-server blocking status|off');
		}
		expect(await command(database, 'blocking', 'unblock', '203.0.113.9')).toMatchObject({
			code: 1
		});
		expect(addressActivity(database, NOW).rules).toEqual([]);
	});
});

describe('a paused account from the server (SPEC-RISKY-ACTIONS RA11)', () => {
	it('RA11: resume-account lets it work again, on the record', async () => {
		const database = testDatabase();
		const people = await Promise.all(
			['ada@example.com', 'bob@example.com'].map((email) =>
				addTestUser(database, { email, role: 'admin', password: PASSWORD })
			)
		);
		const id = people[0]?.id ?? '';
		expect(pauseAccount(database, id, 'Reads secrets', '192.0.2.7', NOW)).toBe('paused');
		expect(await command(database, 'resume-account', '--email', 'ada@example.com')).toMatchObject({
			code: 0
		});
		const row = findUserById(database, id);
		if (row === undefined) throw new Error('no such account');
		expect(isPaused(row)).toBe(false);
		expect(kinds(database)).toContain('account-resumed');
		expect(await command(database, 'resume-account', '--email', 'ada@example.com')).toMatchObject({
			code: 1
		});
	});
});

/**
 * Account recovery from the server's shell (SPEC-SERVER-INSTALL I15, SPEC-SIGN-IN S19,
 * SPEC-TWO-FACTOR TF15): the command line in scripts/account-recovery/cli.ts, and the release
 * bundle's app/account-recovery.js, which `bmuster-server reset-password | reset-two-factor` and
 * the image's `bmuster-server` run, against a database file the way an installed server keeps it.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	openDatabase,
	MIGRATIONS_FOLDER,
	type AppDatabase
} from '#lib/server/database/connection.ts';
import { localCertificates } from '#lib/server/database/schema.ts';
import { listAudit } from '#lib/server/services/audit/audit.ts';
import { verifyPassword } from '#lib/server/services/auth/passwords.ts';
import { isTwoFactorOn } from '#lib/server/services/auth/two-factor.ts';
import { unseenAlerts } from '#lib/server/services/notifications/security-alerts.ts';
import { getSetting } from '#lib/server/services/settings/settings.ts';
import { findUserByEmail } from '#lib/server/services/users/users.ts';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import { addTestUser, NOW, PASSWORD } from '#tests/helpers/people.ts';
import { turnOnTwoFactor } from '#tests/helpers/two-factor.ts';
import { runAccountRecovery } from '../../scripts/account-recovery/cli.ts';
import { APP_ENTRIES, bundleAppEntries } from '../../scripts/release/app-entries.ts';

const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function captured() {
	const out: string[] = [];
	const err: string[] = [];
	return {
		out,
		err,
		io: { out: (line: string) => out.push(line), err: (line: string) => err.push(line) }
	};
}

const SETTINGS = {
	secretsKey: Buffer.alloc(32, 1),
	restart: 'restart it',
	localNetworkModeAtFirstRun: false
};

describe('the account recovery command line (SPEC-SERVER-INSTALL I15)', () => {
	it('shows the usage, and opens no database, for a missing or unknown command or email', async () => {
		for (const argv of [
			[],
			['reset-everything', '--email', 'ada@example.com'],
			['reset-two-factor'],
			['reset-two-factor', '--email', '  '],
			['reset-password', 'ada@example.com'],
			['reset-password', '--email', 'ada@example.com', '--force'],
			['local-network-mode'],
			['local-network-mode', 'maybe'],
			['local-network-mode', 'on', 'off'],
			['local-network-mode', 'on', '--email', 'ada@example.com']
		]) {
			const { out, err, io } = captured();
			const code = await runAccountRecovery(
				argv,
				() => {
					throw new Error('opened the database');
				},
				SETTINGS,
				io,
				NOW
			);
			expect(code, argv.join(' ')).toBe(1);
			expect(out).toEqual([]);
			expect(err.join('\n')).toContain('bmuster-server reset-two-factor --email <email>');
		}
	});

	it('turns off two-factor for the account, audited as system (TF15)', async () => {
		const database = testDatabase();
		const ada = await addTestUser(database, {
			email: 'ada@example.com',
			role: 'admin',
			password: PASSWORD
		});
		await turnOnTwoFactor(database, ada, NOW);
		const { out, err, io } = captured();
		const code = await runAccountRecovery(
			['reset-two-factor', '--email', ' Ada@Example.com '],
			() => database,
			SETTINGS,
			io,
			NOW
		);
		expect(err).toEqual([]);
		expect(code).toBe(0);
		expect(out).toEqual([
			'Two-factor sign-in is off for ada@example.com. They sign in without a code; if the server requires two-factor, they set it up again straight away.'
		]);
		expect(isTwoFactorOn(database, ada.id)).toBe(false);
		expect(listAudit(database, 1)[0]).toMatchObject({
			kind: 'two-factor-reset',
			actorUserId: null,
			target: 'ada@example.com'
		});
	});

	it('prints an admin’s new password once and refuses an unknown email, changing nothing (S19)', async () => {
		const database = testDatabase();
		await addTestUser(database, { email: 'ada@example.com', role: 'admin', password: PASSWORD });
		const reset = captured();
		expect(
			await runAccountRecovery(
				['reset-password', '--email', 'ada@example.com'],
				() => database,
				SETTINGS,
				reset.io,
				NOW
			)
		).toBe(0);
		const password = reset.out[2]?.trim() ?? '';
		expect(password).toMatch(/^[A-Za-z0-9_-]{24}$/);
		const hash = findUserByEmail(database, 'ada@example.com')?.passwordHash ?? '';
		expect(await verifyPassword(hash, password)).toBe(true);

		const before = listAudit(database, 50).length;
		const unknown = captured();
		expect(
			await runAccountRecovery(
				['reset-two-factor', '--email', 'nobody@example.com'],
				() => database,
				SETTINGS,
				unknown.io,
				NOW
			)
		).toBe(1);
		expect(unknown.err).toEqual(['reset-two-factor: No account has the email nobody@example.com.']);
		expect(listAudit(database, 50)).toHaveLength(before);
	});
});

describe('bmuster-server local-network-mode (SPEC-ADMIN-SAFETY part 2)', () => {
	async function run(database: AppDatabase, argv: string[], settings = SETTINGS) {
		const { out, err, io } = captured();
		const code = await runAccountRecovery(
			['local-network-mode', ...argv],
			() => database,
			settings,
			io,
			NOW
		);
		expect(err).toEqual([]);
		expect(code).toBe(0);
		return out.join('\n');
	}

	it('AS4: on makes the certificate, is audited as system, and alerts the admins', async () => {
		const database = testDatabase();
		const ada = await addTestUser(database, {
			email: 'ada@example.com',
			role: 'admin',
			password: PASSWORD
		});
		const said = await run(database, ['on', '--restart', 'sudo systemctl restart it']);
		expect(said).toContain('Local network mode is on.');
		expect(said).toContain('forward with https');
		expect(said).toContain('sudo systemctl restart it');
		expect(getSetting(database, 'localNetworkMode')).toBe(true);
		expect(database.select().from(localCertificates).all()).toHaveLength(1);
		expect(listAudit(database, 1)[0]).toMatchObject({
			kind: 'setting-changed',
			actorUserId: null,
			detail: { from: 'false', to: 'true', source: 'the server command line' }
		});
		expect(unseenAlerts(database, ada.id)).toMatchObject([{ madeBy: 'the server command line' }]);

		const entries = listAudit(database, 50).length;
		expect(await run(database, ['on'])).toContain('is on already.');
		expect(listAudit(database, 50)).toHaveLength(entries);
		expect(unseenAlerts(database, ada.id)).toHaveLength(1);

		const off = await run(database, ['off']);
		expect(off).toContain('forward with http,');
		expect(off).toContain('restart it');
		expect(getSetting(database, 'localNetworkMode')).toBe(false);
	});

	it('AS4: off says when the settings file would turn it on again', async () => {
		const database = testDatabase();
		await run(database, ['on']);
		const settings = { ...SETTINGS, localNetworkModeAtFirstRun: true };
		expect(await run(database, ['off'], settings)).toContain('Remove that line first.');
	});
});

describe('the release bundle carries the account recovery entry (SPEC-SERVER-INSTALL I15)', () => {
	it('names the file the launcher runs', () => {
		expect(Object.keys(APP_ENTRIES)).toEqual(['server', 'account-recovery', 'bundle-check']);
		const launcher = readFileSync('agent/crates/server/src/recovery.rs', 'utf8');
		expect(launcher).toContain('pub const ENTRY: &str = "account-recovery.js";');
	});

	it('bundles app/account-recovery.js, which resets two-factor in a database file as the server keeps it', async () => {
		const root = mkdtempSync(join(tmpdir(), 'bmuster-recovery-'));
		folders.push(root);
		// app/ as the release lays it out: the bundled entries, node_modules and the migrations.
		const app = join(root, 'app');
		await bundleAppEntries(app);
		symlinkSync(resolve('node_modules'), join(app, 'node_modules'), 'junction');
		mkdirSync(join(app, MIGRATIONS_FOLDER, '..'), { recursive: true });
		symlinkSync(resolve(MIGRATIONS_FOLDER), join(app, MIGRATIONS_FOLDER), 'junction');

		const databasePath = join(root, 'data', 'bmuster.db');
		const database = openDatabase(databasePath);
		const ada = await addTestUser(database, {
			email: 'ada@example.com',
			role: 'admin',
			password: PASSWORD
		});
		await turnOnTwoFactor(database, ada, NOW);
		database.$client.close();

		const result = spawnSync(
			process.execPath,
			['account-recovery.js', 'reset-two-factor', '--email', 'ada@example.com'],
			{
				cwd: app,
				encoding: 'utf8',
				env: {
					PATH: process.env['PATH'],
					DATABASE_PATH: databasePath,
					SECRETS_KEY: Buffer.alloc(32, 1).toString('base64'),
					RELEASES_PATH: join(root, 'releases')
				}
			}
		);
		expect(result.stderr).toBe('');
		expect(result.status).toBe(0);
		expect(result.stdout).toContain('Two-factor sign-in is off for ada@example.com.');

		const after = openDatabase(databasePath);
		expect(isTwoFactorOn(after, ada.id)).toBe(false);
		expect(listAudit(after, 1)[0]).toMatchObject({
			kind: 'two-factor-reset',
			actorUserId: null,
			detail: { how: 'from the server command line' }
		});
		after.$client.close();
	}, 120_000);
});

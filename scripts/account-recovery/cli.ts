/**
 * Account recovery from the server's own shell (SPEC-SIGN-IN S19, SPEC-TWO-FACTOR TF15,
 * SPEC-SERVER-INSTALL I15) and local network mode (SPEC-ADMIN-SAFETY part 2): the one entry behind `npm run admin:reset`, `npm run
 * two-factor:reset`, `bmuster-server reset-password | reset-two-factor | local-network-mode` on an installed server
 * and the image's `bmuster-server` for `docker exec`.
 *
 * Whoever can run it can already read the server's settings and database, so it asks nothing
 * more of them. It writes beside the running server like any second SQLite connection (write-ahead
 * log, busy timeout); it never takes the server's data lock. Every change is audited with actor
 * system by the services it calls.
 */
import { parseArgs } from 'node:util';
import type { AppDatabase } from '../../src/lib/server/database/connection.ts';
import { resetAdminPassword } from '../../src/lib/server/services/auth/admin-reset.ts';
import { lanCertificateNames } from '../../src/lib/server/services/agents/local-tls.ts';
import { setLocalNetworkModeFromHost } from '../../src/lib/server/services/agents/local-network-mode-host.ts';
import { hasUsers } from '../../src/lib/server/services/users/users.ts';
import { resetTwoFactorFromHost } from '../../src/lib/server/services/auth/two-factor-reset.ts';

export type RecoveryIo = {
	out: (line: string) => void;
	err: (line: string) => void;
};

/** What `local-network-mode` needs from this server's settings. */
export type HostSettings = {
	secretsKey: Buffer;
	/** The command that restarts this server, unless the launcher names its own with --restart. */
	restart: string;
	/** BMUSTER_LOCAL_NETWORK_MODE=on: a server with no users turns the mode on at start-up. */
	localNetworkModeAtFirstRun: boolean;
};

const USAGE = `Usage: bmuster-server reset-password --email <admin email>
       bmuster-server reset-two-factor --email <email>
       bmuster-server local-network-mode on|off

  reset-password     sets a new password for an enabled admin, prints it once, ends their sessions
  reset-two-factor   turns off two-factor sign-in for any account
  local-network-mode serves https with this server's own certificate (on), or http for a
                     reverse proxy (off), from the next restart

From a source checkout: npm run admin:reset -- --email <admin email>
                        npm run two-factor:reset -- --email <email>
                        npm run local-network-mode -- on|off`;

type Request =
	| { kind: 'reset-password'; email: string }
	| { kind: 'reset-two-factor'; email: string }
	| { kind: 'local-network-mode'; on: boolean; restart: string | undefined }
	| { kind: 'usage'; problem: string };

function parse(argv: readonly string[]): Request {
	let parsed;
	try {
		parsed = parseArgs({
			args: [...argv],
			options: { email: { type: 'string' }, restart: { type: 'string' } },
			allowPositionals: true,
			strict: true
		});
	} catch (error) {
		return { kind: 'usage', problem: error instanceof Error ? error.message : String(error) };
	}
	const { values, positionals } = parsed;
	const [command, ...extra] = positionals;
	if (command === 'local-network-mode') {
		const [mode, ...more] = extra;
		return (mode === 'on' || mode === 'off') && more.length === 0 && values.email === undefined
			? { kind: 'local-network-mode', on: mode === 'on', restart: values.restart }
			: { kind: 'usage', problem: 'Say on or off: local-network-mode on.' };
	}
	if (command !== 'reset-password' && command !== 'reset-two-factor') {
		return {
			kind: 'usage',
			problem: command === undefined ? 'Name a command.' : `Unknown command ${command}.`
		};
	}
	if (extra.length > 0) {
		return { kind: 'usage', problem: `Unexpected ${extra.join(' ')}.` };
	}
	const email = values.email?.trim() ?? '';
	if (email === '') {
		return { kind: 'usage', problem: 'Give the account with --email <email>.' };
	}
	return { kind: command, email };
}

/**
 * Runs one command and returns the process exit code: 0 done, 1 refused or misused (nothing
 * changed). The database is opened only for a well-formed command.
 */
export async function runAccountRecovery(
	argv: readonly string[],
	open: () => AppDatabase,
	settings: HostSettings,
	io: RecoveryIo,
	now: number
): Promise<number> {
	const request = parse(argv);
	switch (request.kind) {
		case 'usage':
			io.err(request.problem);
			io.err(USAGE);
			return 1;
		case 'reset-password': {
			const result = await resetAdminPassword(open(), request.email, now);
			if (result.kind === 'refused') {
				io.err(`reset-password: ${result.message}`);
				return 1;
			}
			io.out(`New password for ${result.email} (shown once; their sessions have ended):`);
			io.out('');
			io.out(`    ${result.password}`);
			io.out('');
			io.out('Sign in with it, then set a password of your own from the Users page.');
			return 0;
		}
		case 'reset-two-factor': {
			const result = resetTwoFactorFromHost(open(), request.email, now);
			if (result.kind === 'refused') {
				io.err(`reset-two-factor: ${result.message}`);
				return 1;
			}
			io.out(
				result.wasOn
					? `Two-factor sign-in is off for ${result.email}. They sign in without a code; if the server requires two-factor, they set it up again straight away.`
					: `${result.email} did not have two-factor sign-in on; any half-finished set-up was cleared.`
			);
			return 0;
		}
		case 'local-network-mode': {
			const { on } = request;
			const database = open();
			const changed = setLocalNetworkModeFromHost(
				database,
				on,
				settings.secretsKey,
				lanCertificateNames(),
				now
			);
			const state = `Local network mode is ${on ? 'on' : 'off'}`;
			io.out(changed.kind === 'changed' ? `${state}.` : `${state} already.`);
			io.out(
				on
					? 'After a restart BMuster serves https with its own certificate. Browsers warn about it once.'
					: 'After a restart BMuster serves http, for a reverse proxy with a trusted certificate in front.'
			);
			io.out(
				`If a reverse proxy is in front, change it to forward with ${on ? 'https' : 'http'}, to the same address and port. Until you do, it shows 502 Bad Gateway.`
			);
			if (!on && settings.localNetworkModeAtFirstRun && !hasUsers(database)) {
				io.out(
					'Nobody has set this server up yet, so BMUSTER_LOCAL_NETWORK_MODE=on in its settings turns the mode on again at the restart. Remove that line first.'
				);
			}
			io.out('Wait a few seconds, so that connected machines hear of the change, then restart:');
			io.out('');
			io.out(`    ${request.restart ?? settings.restart}`);
			return 0;
		}
	}
}

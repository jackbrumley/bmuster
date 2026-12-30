/**
 * node scripts/account-recovery.ts reset-password | reset-two-factor --email <email>
 * node scripts/account-recovery.ts local-network-mode on | off
 * node scripts/account-recovery.ts blocking status | off | unblock <address> | allow <address>
 * node scripts/account-recovery.ts resume-account --email <email>
 *
 * The way back in for someone with a shell on the server (see scripts/account-recovery/cli.ts).
 * From a checkout it runs as `npm run admin:reset` and `npm run two-factor:reset`; the release
 * bundle carries it as app/account-recovery.js, which `bmuster-server` runs for the same commands
 * with the installed server's settings and data.
 */
import { openDatabase } from '../src/lib/server/database/connection.ts';
import { env } from '../src/lib/server/env.ts';
import { hostCommands } from '../src/lib/server/services/settings/host-commands.ts';
import { runAccountRecovery } from './account-recovery/cli.ts';

process.exitCode = await runAccountRecovery(
	process.argv.slice(2),
	() => openDatabase(env.databasePath),
	{
		secretsKey: env.secretsKey,
		restart: hostCommands(env.launcher).restart,
		localNetworkModeAtFirstRun: env.localNetworkModeAtFirstRun
	},
	{
		out: (line) => {
			console.log(line);
		},
		err: (line) => {
			console.error(line);
		}
	},
	Date.now()
);

import { dev } from '$app/env';
import { canManageServer, machineIdsWith } from '#lib/server/services/access/access.ts';
import { unknownProxy } from '#lib/domain/settings/trusted-proxies.ts';
import { serverUpdates } from '#lib/server/services/server-updates/live.ts';
import type { BackupHealth } from '#lib/domain/settings/backup-health.ts';
import { servingChange, type Hosting } from '#lib/domain/settings/hosting.ts';
import { database } from '#lib/server/database/app-database.ts';
import { backupHealth } from '#lib/server/database/snapshots.ts';
import { env } from '#lib/server/env.ts';
import { loadsOnEveryPage } from '#lib/server/guards/every-page.ts';
import { page } from '#lib/server/guards/page.ts';
import { arrival, clientTrace } from '#lib/server/hooks/client-address.ts';
import { approvalsNav } from '#lib/server/services/commands/approvers.ts';
import { unseenAlerts } from '#lib/server/services/notifications/security-alerts.ts';
import { assistantStatus } from '#lib/server/services/oauth/grants.ts';
import { localTlsStatus } from '#lib/server/services/agents/local-tls.ts';
import { hostCommands } from '#lib/server/services/settings/host-commands.ts';
import { setUpAt } from '#lib/server/services/users/users.ts';
import { servedCertificate } from '#lib/server/tls/served-certificate.ts';
import type { RequestEvent } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';

/** How this server is reached and what a waiting restart changes (SPEC-ADMIN-GUIDANCE). */
function hosting(event: RequestEvent): Hosting {
	return {
		arrival: arrival(event),
		commands: hostCommands(env.launcher),
		waiting: servingChange(localTlsStatus(database, servedCertificate()))
	};
}

/** Whether the nightly copies are made; null in the dev server and in memory, which make none. */
function backups(): BackupHealth | null {
	return dev || env.databasePath === ':memory:'
		? null
		: backupHealth(env.databasePath, env.backupSchedule, setUpAt(database), new Date());
}

/**
 * Every console page needs a session (SPEC-SIGN-IN S7); the frame shows who
 * it is, the local network mode banner (SPEC-INSTALL-OPTIONS L3), and the Commands tab for
 * people who may run commands somewhere (SPEC-COMMANDS C20), and which AI assistant is working as
 * them right now (SPEC-MCP M15), and Approvals with its count for people who may approve an AI
 * assistant's command (SPEC-MCP M26). Admins also get the security changes they have not
 * dismissed (SPEC-SECURITY-HARDENING A9), and a change that waits for a restart
 * (SPEC-ADMIN-GUIDANCE AG2), and nightly copies that are not being made (SPEC-ADMIN-SAFETY part 4).
 */
export const load: LayoutServerLoad = page.user((event, { user }) => {
	// Reading the path loads the frame again on every page, for what only time changes (SPEC-LIVE LV4).
	loadsOnEveryPage(event.url);
	return {
		user,
		serverUpdate: canManageServer(user) ? serverUpdates().view() : null,
		// What is served now, not the setting: a change waits for a restart (SPEC-ADMIN-GUIDANCE AG2).
		localNetworkMode: servedCertificate().kind === 'own',
		runCommands: machineIdsWith(database, user, 'run-commands').size > 0,
		assistant: assistantStatus(database, user.id, Date.now()),
		approvals: approvalsNav(database, user),
		securityAlerts: canManageServer(user) ? unseenAlerts(database, user.id) : [],
		unknownProxy: canManageServer(user) ? unknownProxy(clientTrace(event)) : null,
		hosting: canManageServer(user) ? hosting(event) : null,
		backups: canManageServer(user) ? backups() : null
	};
});

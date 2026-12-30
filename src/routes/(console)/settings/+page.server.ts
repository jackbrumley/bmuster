import { database } from '#lib/server/database/app-database.ts';
import { env } from '#lib/server/env.ts';
import { page } from '#lib/server/guards/page.ts';
import { clientTrace } from '#lib/server/hooks/client-address.ts';
import { localTlsStatus } from '#lib/server/services/agents/local-tls.ts';
import { machineAddresses } from '#lib/server/services/machines/machine-addresses.ts';
import { recoveryFacts } from '#lib/server/services/settings/recovery.ts';
import { listSettings } from '#lib/server/services/settings/settings.ts';
import { trustedProxies } from '#lib/server/services/settings/trusted-proxies.ts';
import { servedCertificate } from '#lib/server/tls/served-certificate.ts';
import type { PageServerLoad } from './$types';

/**
 * Server settings (SPEC-SIGN-IN S16, SPEC-INSTALL-OPTIONS L1), the trusted proxies (SPEC-PROXY)
 * and how to recover this server (SPEC-SERVER-INSTALL I17); admins only.
 */
export const load: PageServerLoad = page.admin((event, { user }) => ({
	settings: listSettings(database),
	localTls: localTlsStatus(database, servedCertificate()),
	machines: machineAddresses(database),
	proxies: { trusted: trustedProxies(database), you: clientTrace(event) },
	recovery: recoveryFacts({
		launcher: env.launcher,
		databasePath: env.databasePath,
		releasesPath: env.releasesPath,
		backupSchedule: env.backupSchedule,
		email: user.email
	})
}));

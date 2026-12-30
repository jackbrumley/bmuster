import { database } from '#lib/server/database/app-database.ts';
import { env } from '#lib/server/env.ts';
import { page } from '#lib/server/guards/page.ts';
import { recoveryFacts } from '#lib/server/services/settings/recovery.ts';
import { listSettings } from '#lib/server/services/settings/settings.ts';
import type { PageServerLoad } from './$types';

/**
 * Settings → General (SPEC-SIGN-IN S16) and how to recover this server (SPEC-SERVER-INSTALL I17);
 * admins only.
 */
export const load: PageServerLoad = page.admin((_event, { user }) => ({
	settings: listSettings(database),
	recovery: recoveryFacts({
		launcher: env.launcher,
		databasePath: env.databasePath,
		releasesPath: env.releasesPath,
		backupSchedule: env.backupSchedule,
		email: user.email
	})
}));

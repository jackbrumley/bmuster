import { database } from '#lib/server/database/app-database.ts';
import { rechecked } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import { sendTestLogMessage } from '#lib/server/services/security/log-forwarding.ts';
import { SYSLOG_TIMEOUTS } from '#lib/server/services/security/syslog-connection.ts';
import type { RequestHandler } from './$types';

/** POST /api/settings/log-forwarding/test: one message with the saved settings, on or off. */
export const POST: RequestHandler = route.admin(
	rechecked(async (_event, { user }) =>
		Response.json({
			result: await sendTestLogMessage(database, user, SYSLOG_TIMEOUTS, Date.now())
		})
	)
);

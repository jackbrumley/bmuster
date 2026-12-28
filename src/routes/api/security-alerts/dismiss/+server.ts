import { dismissAlertsRequestSchema } from '#lib/schemas/notifications/security-alerts.ts';
import { database } from '#lib/server/database/app-database.ts';
import { route } from '#lib/server/guards/route.ts';
import { dismissAlerts } from '#lib/server/services/notifications/security-alerts.ts';
import { invalidRequest, readJson } from '../../replies.server.ts';
import type { RequestHandler } from './$types';

/** POST /api/security-alerts/dismiss: this admin has read them (SPEC-SECURITY-HARDENING A9). */
export const POST: RequestHandler = route.admin(async ({ request }, { user }) => {
	const parsed = dismissAlertsRequestSchema.safeParse(await readJson(request));
	if (!parsed.success) {
		return invalidRequest(parsed.error);
	}
	dismissAlerts(database, user.id, parsed.data.upToIso, Date.now());
	return Response.json({ dismissed: true });
});

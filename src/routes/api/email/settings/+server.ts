import { updateEmailSettingsRequestSchema } from '#lib/schemas/email/email.ts';
import { database } from '#lib/server/database/app-database.ts';
import { env } from '#lib/server/env.ts';
import { rechecked } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import { wakeEmailWorker } from '#lib/server/services/email/email-worker.ts';
import { changeEmailSettings } from '#lib/server/services/notifications/alerted-settings.ts';
import { invalidRequest, readJson } from '../../replies.server.ts';
import type { RequestHandler } from './$types';

/**
 * PATCH /api/email/settings: every email setting at once (SPEC-EMAIL E1);
 * each change is audited. The password is write-only: keep, replace or clear.
 */
export const PATCH: RequestHandler = route.admin(
	rechecked(async ({ request, getClientAddress }, { user }) => {
		const parsed = updateEmailSettingsRequestSchema.safeParse(await readJson(request));
		if (!parsed.success) {
			return invalidRequest(parsed.error);
		}
		const change = changeEmailSettings(
			database,
			{ userId: user.id, ip: getClientAddress() },
			parsed.data,
			env.secretsKey,
			Date.now()
		);
		if (change.kind === 'refused') {
			return Response.json({ message: change.message }, { status: 400 });
		}
		// Messages that waited while email was off can go now.
		wakeEmailWorker();
		return Response.json({ settings: change.settings });
	})
);

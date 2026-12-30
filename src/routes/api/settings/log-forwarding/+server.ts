import { logForwardingRequestSchema } from '#lib/schemas/security/log-forwarding.ts';
import { database } from '#lib/server/database/app-database.ts';
import { rechecked } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import {
	logForwardingView,
	saveLogForwarding
} from '#lib/server/services/security/log-forwarding.ts';
import { invalidRequest, readJson } from '../../replies.server.ts';
import type { RequestHandler } from './$types';

/** GET /api/settings/log-forwarding: where Activity is forwarded, and how the last try went. */
export const GET: RequestHandler = route.admin(() =>
	Response.json({ forwarding: logForwardingView(database) })
);

/** PUT /api/settings/log-forwarding: asks who is there, is audited and alerts admins (ST15). */
export const PUT: RequestHandler = route.admin(
	rechecked(async (event, { user }) => {
		const parsed = logForwardingRequestSchema.safeParse(await readJson(event.request));
		if (!parsed.success) {
			return invalidRequest(parsed.error);
		}
		const result = saveLogForwarding(
			database,
			{ userId: user.id, ip: event.getClientAddress() },
			parsed.data,
			Date.now()
		);
		return result.kind === 'saved'
			? Response.json({ forwarding: result.forwarding })
			: Response.json({ message: result.message }, { status: result.status });
	})
);

import { aiAccessRequestSchema } from '#lib/schemas/mcp/console.ts';
import { database } from '#lib/server/database/app-database.ts';
import { rechecked } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import { writeAiReach } from '#lib/server/services/oauth/mcp-settings.ts';
import { sessionRelay } from '#lib/server/services/sessions/relay.ts';
import { reviewAllSessions } from '#lib/server/services/sessions/session-access.ts';
import { invalidRequest, readJson } from '../../replies.server.ts';
import type { RequestHandler } from './$types';

/**
 * PUT /api/mcp/ai-access: what AI assistants may reach (admins; SPEC-MCP M60). Audited when it
 * changes. It adds and changes no access rule, and gives no person anything new.
 */
export const PUT: RequestHandler = route.admin(
	rechecked(async ({ request, getClientAddress }, { user }) => {
		const parsed = aiAccessRequestSchema.safeParse(await readJson(request));
		if (!parsed.success) {
			return invalidRequest(parsed.error);
		}
		writeAiReach(
			database,
			{ userId: user.id, ip: getClientAddress() },
			parsed.data.reach,
			Date.now()
		);
		reviewAllSessions(database, sessionRelay(), Date.now());
		return Response.json({ reach: parsed.data.reach });
	})
);

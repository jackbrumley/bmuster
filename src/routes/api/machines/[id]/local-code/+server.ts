import { error } from '@sveltejs/kit';
import { database } from '#lib/server/database/app-database.ts';
import { env } from '#lib/server/env.ts';
import { refusalReply } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import { viewLocalCode } from '#lib/server/services/agents/local-page.ts';
import { openingRefusal } from '#lib/server/services/auth/recheck.ts';
import { SESSION_COOKIE } from '#lib/server/services/auth/sessions.ts';
import type { RequestHandler } from './$types';

/**
 * POST /api/machines/<id>/local-code: the agent's local page code now and the seconds until it
 * changes (SPEC-AGENT-LOCAL). Admins; audited. POST because each view may write the audit log.
 */
export const POST: RequestHandler = route.admin(({ params, cookies }, { user }) => {
	const now = Date.now();
	// It opens the machine's own page, so it asks like opening a session does (SPEC-RECHECK A2).
	const sessionToken = cookies.get(SESSION_COOKIE) ?? '';
	const refusal = openingRefusal(database, { user, sessionToken }, now);
	if (refusal !== undefined) {
		return refusalReply(refusal);
	}
	const reply = viewLocalCode(database, params.id, user.id, env.secretsKey, now);
	if (reply === undefined) {
		error(404, 'No machine with this id');
	}
	return Response.json(reply);
});

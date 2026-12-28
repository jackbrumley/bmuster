import { withRecheckSchema } from '#lib/schemas/auth/recheck.ts';
import { database } from '#lib/server/database/app-database.ts';
import { env } from '#lib/server/env.ts';
import { refusalReply } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import { recheckRefusal } from '#lib/server/services/auth/recheck.ts';
import { SESSION_COOKIE } from '#lib/server/services/auth/sessions.ts';
import { invalidRequest, readJson } from '../../replies.server.ts';
import type { RequestHandler } from './$types';

/**
 * POST /api/account/recheck: proves it is still the person, for this console session, before
 * opening something (SPEC-RECHECK A2). The page then sends what it was opening again. A security
 * change does not come here: it carries its own answer.
 */
export const POST: RequestHandler = route.user(async (event, { user }) => {
	const parsed = withRecheckSchema.safeParse(await readJson(event.request));
	if (!parsed.success) {
		return invalidRequest(parsed.error);
	}
	const refusal = await recheckRefusal(
		{
			database,
			secretsKey: env.secretsKey,
			user,
			sessionToken: event.cookies.get(SESSION_COOKIE) ?? '',
			ip: event.getClientAddress(),
			now: Date.now()
		},
		'opening',
		parsed.data.recheck
	);
	return refusal === undefined ? Response.json({ confirmed: true }) : refusalReply(refusal);
});

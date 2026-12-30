import { resumeAccountRequestSchema } from '#lib/schemas/users/resume-account.ts';
import { database } from '#lib/server/database/app-database.ts';
import { rechecked } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import { resumeAccount } from '#lib/server/services/users/account-pause.ts';
import { userView } from '#lib/server/services/users/users.ts';
import { invalidRequest, readJson } from '../../../replies.server.ts';
import type { RequestHandler } from './$types';

/** POST /api/users/<id>/resume: lets a paused account work again (SPEC-RISKY-ACTIONS RA11). */
export const POST: RequestHandler = route.admin(
	rechecked(async (event, { user }) => {
		const parsed = resumeAccountRequestSchema.safeParse(await readJson(event.request));
		if (!parsed.success) {
			return invalidRequest(parsed.error);
		}
		const result = resumeAccount(
			database,
			{ userId: user.id, ip: event.getClientAddress() },
			event.params.id,
			parsed.data.note,
			Date.now()
		);
		return result.kind === 'resumed'
			? Response.json({ user: userView(database, event.params.id) })
			: Response.json({ message: result.message }, { status: result.status });
	})
);

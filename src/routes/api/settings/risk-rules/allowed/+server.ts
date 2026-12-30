import { allowCommandSchema } from '#lib/schemas/risk/risk-rules.ts';
import { database } from '#lib/server/database/app-database.ts';
import { rechecked } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import { allowCommand } from '#lib/server/services/risk/manage-rules.ts';
import { invalidRequest, readJson } from '../../../replies.server.ts';
import { ruleReply } from '../rule-reply.server.ts';
import type { RequestHandler } from './$types';

/** PUT /api/settings/risk-rules/allowed: allows this version of a saved command, or stops (RA12). */
export const PUT: RequestHandler = route.admin(
	rechecked(async (event, { user }) => {
		const parsed = allowCommandSchema.safeParse(await readJson(event.request));
		if (!parsed.success) {
			return invalidRequest(parsed.error);
		}
		const now = Date.now();
		const source = { userId: user.id, ip: event.getClientAddress() };
		return ruleReply(allowCommand(database, source, parsed.data, now), now);
	})
);

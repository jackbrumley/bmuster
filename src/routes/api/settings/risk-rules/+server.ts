import type { RequestEvent } from '@sveltejs/kit';
import {
	addRiskRuleSchema,
	changeRiskRuleSchema,
	removeRiskRuleSchema
} from '#lib/schemas/risk/risk-rules.ts';
import { database } from '#lib/server/database/app-database.ts';
import { rechecked } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import {
	addRiskRule,
	changeRiskRule,
	removeRiskRule,
	riskRulesView
} from '#lib/server/services/risk/manage-rules.ts';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import { invalidRequest, readJson } from '../../replies.server.ts';
import { ruleReply } from './rule-reply.server.ts';
import type { RequestHandler } from './$types';

const sourceOf = (event: RequestEvent, user: ConsoleUser) => ({
	userId: user.id,
	ip: event.getClientAddress()
});

/** GET /api/settings/risk-rules: the rules, what they matched, and allowed saved commands. */
export const GET: RequestHandler = route.admin(() =>
	Response.json(riskRulesView(database, Date.now()))
);

/** POST: adds a phrase rule (SPEC-RISKY-ACTIONS RA12). */
export const POST: RequestHandler = route.admin(
	rechecked(async (event, { user }) => {
		const parsed = addRiskRuleSchema.safeParse(await readJson(event.request));
		if (!parsed.success) {
			return invalidRequest(parsed.error);
		}
		const now = Date.now();
		return ruleReply(addRiskRule(database, sourceOf(event, user), parsed.data, now), now);
	})
);

/** PUT: another level for a rule. */
export const PUT: RequestHandler = route.admin(
	rechecked(async (event, { user }) => {
		const parsed = changeRiskRuleSchema.safeParse(await readJson(event.request));
		if (!parsed.success) {
			return invalidRequest(parsed.error);
		}
		const now = Date.now();
		return ruleReply(changeRiskRule(database, sourceOf(event, user), parsed.data, now), now);
	})
);

/** DELETE: removes a rule an admin added. */
export const DELETE: RequestHandler = route.admin(
	rechecked(async (event, { user }) => {
		const parsed = removeRiskRuleSchema.safeParse(await readJson(event.request));
		if (!parsed.success) {
			return invalidRequest(parsed.error);
		}
		const now = Date.now();
		return ruleReply(removeRiskRule(database, sourceOf(event, user), parsed.data.id, now), now);
	})
);

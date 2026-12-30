import { database } from '#lib/server/database/app-database.ts';
import { riskRulesView, type RuleChange } from '#lib/server/services/risk/manage-rules.ts';

/** The rules as they are after a change, or why there was none. */
export function ruleReply(change: RuleChange, now: number): Response {
	return change.kind === 'changed'
		? Response.json(riskRulesView(database, now))
		: Response.json({ message: change.message }, { status: change.status });
}

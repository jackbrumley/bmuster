import { and, eq, isNotNull } from 'drizzle-orm';
import {
	effectiveMatches,
	matchPhrases,
	RISK_RULES,
	type EffectiveMatch,
	type RiskOverride
} from '#lib/domain/risk/rules.ts';
import type { Queryable } from '../../database/connection.ts';
import { riskAllowedCommands, riskRules } from '../../database/schema.ts';

/** The risky-action rules as they are now (SPEC-RISKY-ACTIONS "The rules"): **security work**. */

/** What a match, or a sign that pauses an account, is called where people read it. */
export type RuleText = { id: string; name: string; reason: string };

/** Not rules anybody can change: what the server itself reports. */
const OWN: readonly RuleText[] = [
	{
		id: 'unchecked',
		name: 'Could not be checked',
		reason: 'BMuster could not check this.'
	},
	{
		id: 'many-machines',
		name: 'Many machines at once',
		reason: 'It opened many more machines than usual within 10 minutes.'
	},
	{
		id: 'would-pause',
		name: 'Would have paused the account',
		reason: 'With risky actions on, this account would have been paused.'
	}
];

export function ruleText(database: Queryable, id: string): RuleText {
	const known = [...RISK_RULES, ...OWN].find((rule) => rule.id === id);
	if (known !== undefined) {
		return { id, name: known.name, reason: known.reason };
	}
	const added = database.select().from(riskRules).where(eq(riskRules.id, id)).get();
	return {
		id,
		name: added?.name ?? 'A rule that was removed',
		reason: 'It has a phrase an admin of this server marked as risky.'
	};
}

/**
 * The matches that count, with the levels admins set. `builtIn` holds the built-in rules that
 * matched, `texts` what the added phrases are looked for in. It may throw: the caller holds.
 */
export function countingMatches(
	database: Queryable,
	builtIn: readonly string[],
	texts: readonly string[]
): EffectiveMatch[] {
	const levels = new Map<string, RiskOverride>(
		database
			.select({ id: riskRules.id, level: riskRules.level })
			.from(riskRules)
			.all()
			.map((row) => [row.id, row.level])
	);
	const phrases = database
		.select({ id: riskRules.id, phrase: riskRules.phrase })
		.from(riskRules)
		.where(isNotNull(riskRules.phrase))
		.all()
		.map((row) => ({ id: row.id, phrase: row.phrase ?? '' }));
	return effectiveMatches(
		[...builtIn, ...texts.flatMap((text) => matchPhrases(text, phrases))],
		levels
	);
}

/** Whether an admin allowed exactly this version of a saved command. */
export function isAllowedCommand(
	database: Queryable,
	savedCommandId: string,
	version: number
): boolean {
	return (
		database
			.select({ version: riskAllowedCommands.version })
			.from(riskAllowedCommands)
			.where(
				and(
					eq(riskAllowedCommands.savedCommandId, savedCommandId),
					eq(riskAllowedCommands.version, version)
				)
			)
			.get() !== undefined
	);
}

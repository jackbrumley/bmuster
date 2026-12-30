import { z } from 'zod';

/** Requests and replies about the risky-action rules (SPEC-RISKY-ACTIONS "The rules"). */
const RISK_LEVELS = ['off', 'watch', 'hold'] as const;

const levelSchema = z.enum(RISK_LEVELS);

export const addRiskRuleSchema = z.object({
	name: z.string().trim().min(1, 'Give the rule a name.').max(60, 'Use at most 60 characters.'),
	phrase: z
		.string()
		.trim()
		.min(3, 'Use at least 3 characters, or it would match almost everything.')
		.max(200, 'Use at most 200 characters.')
});

export const changeRiskRuleSchema = z.object({ id: z.string().min(1).max(64), level: levelSchema });

export const removeRiskRuleSchema = z.object({ id: z.uuid() });

export const allowCommandSchema = z.object({
	savedCommandId: z.uuid(),
	version: z.int().min(1),
	allowed: z.boolean()
});

export const riskRulesViewSchema = z.object({
	rules: z.array(
		z.object({
			id: z.string(),
			name: z.string(),
			/** What it looks for, or the phrase of an added rule. */
			detail: z.string(),
			level: levelSchema,
			/** Added by an admin, so it can be removed. */
			added: z.boolean(),
			/** How often it matched in the last 30 days. */
			matches: z.number()
		})
	),
	/** Every saved command, and whether this version is allowed whatever the rules say. */
	commands: z.array(
		z.object({ id: z.string(), name: z.string(), version: z.number(), allowed: z.boolean() })
	),
	recent: z.array(
		z.object({
			id: z.string(),
			person: z.string(),
			rule: z.string(),
			machine: z.string(),
			way: z.enum(['command', 'assistant', 'file', 'terminal']),
			outcome: z.enum(['watched', 'held', 'approved', 'denied', 'expired', 'cancelled']),
			atIso: z.string()
		})
	)
});

export type RiskRulesView = z.infer<typeof riskRulesViewSchema>;

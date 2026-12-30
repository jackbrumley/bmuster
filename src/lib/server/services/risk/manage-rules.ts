import { and, count, desc, eq, gt, isNotNull } from 'drizzle-orm';
import type { z } from 'zod';
import { RISK_RULES } from '#lib/domain/risk/rules.ts';
import type {
	addRiskRuleSchema,
	allowCommandSchema,
	changeRiskRuleSchema,
	RiskRulesView
} from '#lib/schemas/risk/risk-rules.ts';
import type { AppDatabase, Queryable } from '../../database/connection.ts';
import {
	machines,
	riskAllowedCommands,
	riskEvents,
	riskRules,
	savedCommands,
	users
} from '../../database/schema.ts';
import { recordAudit } from '../audit/audit.ts';
import { alertAdmins } from '../notifications/security-alerts.ts';
import { ruleText } from './risk-rules.ts';

/**
 * What admins see and change about the risky-action rules (SPEC-RISKY-ACTIONS RA12): **security
 * work**. Every change is audited and alerts all admins. An added rule is a plain phrase, never a
 * pattern, so no admin can write one that hangs the server.
 */
const SHOWN_MS = 30 * 24 * 60 * 60_000;
const SHOWN_EVENTS = 50;
const MAX_ADDED = 100;

export function riskRulesView(database: Queryable, now: number): RiskRulesView {
	const saved = new Map(
		database
			.select()
			.from(riskRules)
			.all()
			.map((row) => [row.id, row])
	);
	const matches = new Map(
		database
			.select({ rule: riskEvents.rule, times: count() })
			.from(riskEvents)
			.where(gt(riskEvents.at, new Date(now - SHOWN_MS)))
			.groupBy(riskEvents.rule)
			.all()
			.map((row) => [row.rule, row.times])
	);
	const allowed = new Set(
		database
			.select()
			.from(riskAllowedCommands)
			.all()
			.map((row) => `${row.savedCommandId} ${String(row.version)}`)
	);
	return {
		rules: [
			...RISK_RULES.map(({ id, name, reason, level }) => ({
				id,
				name,
				detail: reason,
				level: saved.get(id)?.level ?? level,
				added: false,
				matches: matches.get(id) ?? 0
			})),
			...[...saved.values()].flatMap(({ id, name, phrase, level }) =>
				phrase === null
					? []
					: [{ id, name, detail: phrase, level, added: true, matches: matches.get(id) ?? 0 }]
			)
		],
		commands: database
			.select({ id: savedCommands.id, name: savedCommands.name, version: savedCommands.version })
			.from(savedCommands)
			.orderBy(savedCommands.name)
			.all()
			.map((row) => ({ ...row, allowed: allowed.has(`${row.id} ${String(row.version)}`) })),
		recent: database
			.select({ event: riskEvents, person: users.name, machine: machines.name })
			.from(riskEvents)
			.innerJoin(users, eq(users.id, riskEvents.userId))
			.leftJoin(machines, eq(machines.id, riskEvents.machineId))
			.where(gt(riskEvents.at, new Date(now - SHOWN_MS)))
			.orderBy(desc(riskEvents.at))
			.limit(SHOWN_EVENTS)
			.all()
			.map(({ event, person, machine }) => ({
				id: event.id,
				person,
				rule: ruleText(database, event.rule).name,
				machine: machine ?? 'Several machines',
				way: event.way,
				outcome: event.outcome,
				atIso: event.at.toISOString()
			}))
	};
}

export type RuleSource = { userId: string; ip: string };

export type RuleChange =
	{ kind: 'changed' } | { kind: 'refused'; status: 404 | 409; message: string };

const gone = (message: string): RuleChange => ({ kind: 'refused', status: 404, message });

/** The audit entry and the alert every change makes, in its own transaction. */
function record(
	database: Queryable,
	source: RuleSource,
	target: string,
	change: string,
	now: number
): void {
	recordAudit(
		database,
		{
			actor: { kind: 'user', userId: source.userId },
			kind: 'risk-rule-changed',
			target,
			machineId: null,
			detail: { change, ip: source.ip }
		},
		now
	);
	alertAdmins(
		database,
		{ kind: 'settings-changed', settings: [`Risky action rule “${target}”: ${change}`] },
		{ kind: 'user', ...source },
		now
	);
}

export function changeRiskRule(
	database: AppDatabase,
	source: RuleSource,
	{ id, level }: z.infer<typeof changeRiskRuleSchema>,
	now: number
): RuleChange {
	const builtIn = RISK_RULES.find((rule) => rule.id === id);
	const existing = database.select().from(riskRules).where(eq(riskRules.id, id)).get();
	const name = builtIn?.name ?? existing?.name;
	if (name === undefined) {
		return gone('That rule was removed.');
	}
	const set = { level, updatedAt: new Date(now), updatedBy: source.userId };
	database.transaction((transaction) => {
		transaction
			.insert(riskRules)
			.values({ id, name, phrase: existing?.phrase ?? null, ...set })
			.onConflictDoUpdate({ target: riskRules.id, set })
			.run();
		record(transaction, source, name, level, now);
	});
	return { kind: 'changed' };
}

export function addRiskRule(
	database: AppDatabase,
	source: RuleSource,
	{ name, phrase }: z.infer<typeof addRiskRuleSchema>,
	now: number
): RuleChange {
	const added = database.select().from(riskRules).where(isNotNull(riskRules.phrase)).all();
	if (added.length >= MAX_ADDED) {
		return {
			kind: 'refused',
			status: 409,
			message: `There are already ${String(MAX_ADDED)} added rules. Remove one first.`
		};
	}
	database.transaction((transaction) => {
		transaction
			.insert(riskRules)
			.values({
				id: crypto.randomUUID(),
				name,
				phrase,
				level: 'hold',
				updatedAt: new Date(now),
				updatedBy: source.userId
			})
			.run();
		record(transaction, source, name, 'added', now);
	});
	return { kind: 'changed' };
}

/** Removes an added rule. A built-in one can only be turned off. */
export function removeRiskRule(
	database: AppDatabase,
	source: RuleSource,
	id: string,
	now: number
): RuleChange {
	return database.transaction((transaction) => {
		const row = transaction
			.delete(riskRules)
			.where(and(eq(riskRules.id, id), isNotNull(riskRules.phrase)))
			.returning({ name: riskRules.name })
			.get();
		if (row === undefined) {
			return gone('That rule was removed already.');
		}
		record(transaction, source, row.name, 'removed', now);
		return { kind: 'changed' };
	});
}

/** Allows or stops allowing exactly this version of a saved command, whatever the rules say. */
export function allowCommand(
	database: AppDatabase,
	source: RuleSource,
	{ savedCommandId, version, allowed }: z.infer<typeof allowCommandSchema>,
	now: number
): RuleChange {
	const command = database
		.select({ name: savedCommands.name, version: savedCommands.version })
		.from(savedCommands)
		.where(eq(savedCommands.id, savedCommandId))
		.get();
	if (command === undefined) {
		return gone('That saved command was deleted.');
	}
	if (allowed && command.version !== version) {
		return {
			kind: 'refused',
			status: 409,
			message: 'This saved command was changed a moment ago. Read it again before you allow it.'
		};
	}
	database.transaction((transaction) => {
		transaction
			.delete(riskAllowedCommands)
			.where(eq(riskAllowedCommands.savedCommandId, savedCommandId))
			.run();
		if (allowed) {
			transaction
				.insert(riskAllowedCommands)
				.values({ savedCommandId, version, allowedAt: new Date(now), allowedBy: source.userId })
				.run();
		}
		record(
			transaction,
			source,
			command.name,
			allowed ? `version ${String(version)} is always allowed` : 'is checked again',
			now
		);
	});
	return { kind: 'changed' };
}

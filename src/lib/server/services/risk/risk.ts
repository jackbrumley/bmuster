import { and, eq, gt, inArray, ne, notLike } from 'drizzle-orm';
import type { CommandScript } from '#lib/domain/commands/commands.ts';
import type { OsFamily } from '#lib/domain/machines/machine.ts';
import { PAUSE_WINDOW_MS, type RiskMode } from '#lib/domain/risk/risk-settings.ts';
import {
	RECONNAISSANCE_KINDS_NEEDED,
	RECONNAISSANCE_WINDOW_MS
} from '#lib/domain/risk/reconnaissance.ts';
import {
	matchCommand,
	matchTerminalLine,
	reconnaissanceKinds,
	type EffectiveMatch
} from '#lib/domain/risk/rules.ts';
import type { AppDatabase, Queryable } from '../../database/connection.ts';
import { auditEntries, riskEvents } from '../../database/schema.ts';
import { recordAudit } from '../audit/audit.ts';
import { serverLog } from '../logs/server-log.ts';
import { alertAdmins } from '../notifications/security-alerts.ts';
import { hasNewDevice } from '../security/known-devices.ts';
import { getSetting } from '../settings/settings.ts';
import { pauseAccount } from '../users/account-pause.ts';
import { findUserById } from '../users/users.ts';
import { countingMatches, isAllowedCommand, ruleText, type RuleText } from './risk-rules.ts';

/**
 * Noticing risky actions, and an account that does too many (SPEC-RISKY-ACTIONS): **security
 * work**. A check that throws holds the action. Nothing here keeps, logs or audits a command, a
 * path or anything typed: only which rule, who, where and when.
 */

export type RiskCheck =
	| { kind: 'clear' }
	/** `level` is the rule's own: a hold rule that is only watched still counts towards a pause. */
	| { kind: 'watched'; rule: RuleText; level: 'watch' | 'hold' }
	| { kind: 'held'; rule: RuleText };

const UNCHECKED: RiskCheck = {
	kind: 'held',
	rule: { id: 'unchecked', name: 'Could not be checked', reason: 'BMuster could not check this.' }
};

/** Whether risky actions are held now. A setting that cannot be read counts as on. */
export function riskMode(database: Queryable): RiskMode {
	try {
		return getSetting(database, 'riskyActions');
	} catch (caught) {
		serverLog('error', 'auth', `Could not read the risky actions setting: ${String(caught)}`);
		return 'on';
	}
}

/** Runs the rules, and turns what they found into what happens. It never throws. */
export function check(database: Queryable, matches: () => EffectiveMatch[]): RiskCheck {
	const mode = riskMode(database);
	if (mode === 'off') {
		return { kind: 'clear' };
	}
	try {
		const found = matches();
		const [first] = found;
		const top = found.find((match) => match.level === 'hold') ?? first;
		if (top === undefined) {
			return { kind: 'clear' };
		}
		const rule = ruleText(database, top.id);
		return mode === 'on' && top.level === 'hold'
			? { kind: 'held', rule }
			: { kind: 'watched', rule, level: top.level };
	} catch (caught) {
		// Without the message: it could quote what was being checked.
		serverLog(
			'error',
			'auth',
			`Could not check an action for risk: ${caught instanceof Error ? caught.name : 'unknown error'}`
		);
		return mode === 'on' ? UNCHECKED : { kind: 'clear' };
	}
}

/** Kinds of looking around one account did lately, over several commands. Only in memory. */
const lookedAround = new Map<string, { kind: string; at: number }[]>();

function looksAroundOverTime(userId: string, kinds: readonly string[], now: number): string[] {
	if (kinds.length === 0) {
		return [];
	}
	const recent = (lookedAround.get(userId) ?? []).filter(
		(seen) => now - seen.at < RECONNAISSANCE_WINDOW_MS && !kinds.includes(seen.kind)
	);
	const all = [...recent, ...kinds.map((kind) => ({ kind, at: now }))];
	if (all.length >= RECONNAISSANCE_KINDS_NEEDED) {
		lookedAround.delete(userId);
		return ['looks-around'];
	}
	lookedAround.set(userId, all);
	return [];
}

/** A command on its way to machines; an allowed version of a saved command is not looked at. */
export function checkCommand(
	database: Queryable,
	userId: string,
	scripts: readonly Pick<CommandScript, 'osFamily' | 'command'>[],
	saved: { kind: 'none' } | { kind: 'saved'; id: string; version: number },
	now: number
): RiskCheck {
	return check(database, () => {
		if (saved.kind === 'saved' && isAllowedCommand(database, saved.id, saved.version)) {
			return [];
		}
		const builtIn = scripts.flatMap(({ command, osFamily }) => [
			...matchCommand(command, osFamily),
			...looksAroundOverTime(userId, reconnaissanceKinds(command, osFamily), now)
		]);
		return countingMatches(
			database,
			builtIn,
			scripts.map((script) => script.command)
		);
	});
}

/**
 * What an approver changed a command into. Only the command itself counts: what the approver did
 * before has nothing to do with it.
 */
export function checkEdit(database: Queryable, script: CommandScript): RiskCheck {
	const { command, osFamily } = script;
	return check(database, () =>
		countingMatches(database, matchCommand(command, osFamily), [command])
	);
}

/** A line at a terminal. It has run by the time anybody reads this, so it is only watched. */
export function checkTerminalLine(
	database: Queryable,
	userId: string,
	line: string,
	osFamily: OsFamily,
	now: number
): RiskCheck {
	const found = check(database, () =>
		countingMatches(
			database,
			[
				...matchTerminalLine(line, osFamily),
				...looksAroundOverTime(userId, reconnaissanceKinds(line, osFamily), now)
			],
			[line]
		)
	);
	return found.kind === 'held' ? { kind: 'watched', rule: found.rule, level: 'hold' } : found;
}

export type RiskyAction = {
	/** The held run's or file action's id; what decides it later finds the event by it. */
	id: string;
	userId: string;
	way: 'command' | 'assistant' | 'file' | 'terminal';
	machines: readonly { id: string; name: string }[];
	ip: string;
};

/** The same person and rule are told about once an hour while nothing is held. */
const WATCH_ALERT_MS = 60 * 60_000;

function machinesText(machines: RiskyAction['machines']): string {
	const [only] = machines;
	return machines.length === 1 && only !== undefined
		? only.name
		: `${String(machines.length)} machines`;
}

/** Writes a match down and tells the admins. Call it with what it is about, in one transaction. */
export function recordRisk(
	database: Queryable,
	found: Exclude<RiskCheck, { kind: 'clear' }>,
	action: RiskyAction,
	now: number
): void {
	const held = found.kind === 'held';
	const { userId, way, ip } = action;
	const rule = found.rule.id;
	const told =
		!held &&
		database
			.select({ id: riskEvents.id })
			.from(riskEvents)
			.where(
				and(
					eq(riskEvents.userId, userId),
					eq(riskEvents.rule, rule),
					gt(riskEvents.at, new Date(now - WATCH_ALERT_MS))
				)
			)
			.limit(1)
			.get() !== undefined;
	const [only] = action.machines;
	const machineId = action.machines.length === 1 && only !== undefined ? only.id : null;
	database
		.insert(riskEvents)
		.values({
			id: action.id,
			userId,
			machineId,
			way,
			rule,
			level: held ? 'hold' : found.level,
			outcome: held ? 'held' : 'watched',
			ip,
			at: new Date(now)
		})
		.run();
	const where = machinesText(action.machines);
	recordAudit(
		database,
		{
			actor: { kind: 'user', userId },
			kind: held ? 'risky-action-held' : 'risky-action-noticed',
			target: found.rule.name,
			machineId,
			detail: { machines: where, by: way, ip }
		},
		now
	);
	if (!told) {
		alertAdmins(
			database,
			{
				kind: 'risky-action',
				person: findUserById(database, userId)?.name ?? 'Someone',
				rule: found.rule.name,
				machines: where,
				held
			},
			{ kind: 'user', userId, ip },
			now
		);
	}
}

/** What became of a held action, on its event. */
export function settleRisk(
	database: Queryable,
	id: string,
	outcome: 'approved' | 'denied' | 'expired' | 'cancelled'
): void {
	database.update(riskEvents).set({ outcome }).where(eq(riskEvents.id, id)).run();
}

/** How soon after a new browser, or a rule turned off, one risky action is enough. */
const SOON_MS = 30 * 60_000;

/** Why the account is to be paused now; undefined when it is not. */
function pauseReason(database: Queryable, userId: string, now: number): string | undefined {
	const risky = database
		.select({ id: riskEvents.id })
		.from(riskEvents)
		.where(
			and(
				eq(riskEvents.userId, userId),
				eq(riskEvents.level, 'hold'),
				ne(riskEvents.outcome, 'approved'),
				gt(riskEvents.at, new Date(now - PAUSE_WINDOW_MS))
			)
		)
		.all().length;
	if (risky === 0) {
		return undefined;
	}
	if (risky >= Number(getSetting(database, 'pauseAfterHeldActions'))) {
		return `It did ${String(risky)} risky things within 10 minutes.`;
	}
	if (hasNewDevice(database, userId, SOON_MS, now)) {
		return 'It did something risky soon after signing in with a new device.';
	}
	// Any change that makes the rules weaker: a level, a removed rule, an allowed command.
	const turnedOff = database
		.select({ id: auditEntries.id })
		.from(auditEntries)
		.where(
			and(
				gt(auditEntries.at, new Date(now - SOON_MS)),
				eq(auditEntries.kind, 'risk-rule-changed'),
				eq(auditEntries.actorUserId, userId),
				notLike(auditEntries.detail, '%"change":"added"%'),
				notLike(auditEntries.detail, '%"change":"hold"%'),
				notLike(auditEntries.detail, '%"change":"is checked again"%')
			)
		)
		.limit(1)
		.get();
	return turnedOff === undefined
		? undefined
		: 'It made a risky action rule weaker, and then did something risky.';
}

/** Pauses the account; on Watch only, writes down once that it would have. */
function pause(
	database: AppDatabase,
	userId: string,
	rule: 'would-pause' | 'many-machines',
	reason: string,
	ip: string,
	now: number
): void {
	if (riskMode(database) === 'on') {
		pauseAccount(database, userId, reason, ip, now);
		return;
	}
	const already = database
		.select({ id: riskEvents.id })
		.from(riskEvents)
		.where(
			and(
				eq(riskEvents.userId, userId),
				inArray(riskEvents.rule, ['would-pause', 'many-machines']),
				gt(riskEvents.at, new Date(now - PAUSE_WINDOW_MS))
			)
		)
		.get();
	if (already === undefined) {
		database.transaction((transaction) => {
			recordRisk(
				transaction,
				{ kind: 'watched', rule: ruleText(transaction, rule), level: 'watch' },
				{ id: crypto.randomUUID(), userId, way: 'terminal', machines: [], ip },
				now
			);
		});
	}
}

/** After a match was written down, outside its transaction: whether the account is to stop. */
export function pauseIfTooRisky(
	database: AppDatabase,
	userId: string,
	ip: string,
	now: number
): void {
	const reason = pauseReason(database, userId, now);
	if (reason !== undefined) {
		pause(database, userId, 'would-pause', reason, ip, now);
	}
}

const USUAL_MS = 30 * 24 * 60 * 60_000;

/** The most different machines within any 10 minutes. `opened` is oldest first. */
function busiest(opened: readonly { at: number; machineId: string }[]): number {
	const inWindow = new Map<string, number>();
	let most = 0;
	let first = 0;
	for (const { at, machineId } of opened) {
		inWindow.set(machineId, (inWindow.get(machineId) ?? 0) + 1);
		for (let old = opened[first]; old !== undefined && at - old.at >= PAUSE_WINDOW_MS;) {
			const left = (inWindow.get(old.machineId) ?? 1) - 1;
			if (left === 0) {
				inWindow.delete(old.machineId);
			} else {
				inWindow.set(old.machineId, left);
			}
			first += 1;
			old = opened[first];
		}
		most = Math.max(most, inWindow.size);
	}
	return most;
}

/**
 * After a person opened a machine: whether they opened far more than ever before (RA8). Command
 * runs do not count: one run on many machines is ordinary work, and the rules read its command.
 */
export function pauseIfTooManyMachines(
	database: AppDatabase,
	userId: string,
	ip: string,
	now: number
): void {
	if (riskMode(database) === 'off') {
		return;
	}
	const opened = database
		.select({ at: auditEntries.at, machineId: auditEntries.machineId })
		.from(auditEntries)
		.where(
			and(
				gt(auditEntries.at, new Date(now - USUAL_MS)),
				eq(auditEntries.kind, 'session-opened'),
				eq(auditEntries.actorUserId, userId),
				notLike(auditEntries.detail, '%"type":"command"%')
			)
		)
		.orderBy(auditEntries.at)
		.all()
		.flatMap(({ at, machineId }) => (machineId === null ? [] : [{ at: at.getTime(), machineId }]));
	const since = now - PAUSE_WINDOW_MS;
	const lately = new Set(opened.filter(({ at }) => at > since).map(({ machineId }) => machineId));
	const allowed = Math.max(
		Number(getSetting(database, 'pauseAfterMachines')),
		3 * busiest(opened.filter(({ at }) => at <= since))
	);
	if (lately.size >= allowed) {
		pause(
			database,
			userId,
			'many-machines',
			`It opened ${String(lately.size)} different machines within 10 minutes.`,
			ip,
			now
		);
	}
}

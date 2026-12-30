import type { SignInCheck } from '#lib/domain/auth/sign-in-check.ts';
import {
	COMMAND_LIMITS,
	FIRST_COMMANDS_AGENT,
	commandOsLabel,
	skipReasonLabel,
	type CommandOsFamily,
	type CommandScript,
	type PlannedMachine,
	type SkipReason
} from '#lib/domain/commands/commands.ts';
import { compareAgentVersions, isAgentVersion } from '#lib/domain/machines/agent-version.ts';
import { ASSISTANT_RUN_LIMITS } from '#lib/domain/commands/assistant-runs.ts';
import type { OsFamily } from '#lib/domain/machines/machine.ts';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import type { RecheckRequest } from '#lib/schemas/auth/recheck.ts';
import type { StartRunRequest } from '#lib/schemas/commands/commands.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { asksFirstMessage, permissionsFor, useOf } from '../access/access.ts';
import { isAgentConnected } from '../agents/live-agents.ts';
import { signInCheck } from '../auth/recent-sign-in.ts';
import { recheckRefusal } from '../auth/recheck.ts';
import { machineAgentFacts } from '../machines/machine-views.ts';
import { checkCommand, pauseIfTooRisky, recordRisk } from '../risk/risk.ts';
import { cancelPendingRun, cancelStartedRun } from './assistant-pending.ts';
import { auditRunStarted } from './command-audit.ts';
import type { CommandRunner } from './command-runner.ts';
import { findRun, insertRun, machinesOf, type NewRunSaved } from './command-runs.ts';

/**
 * Starting and cancelling command runs (SPEC-COMMANDS C8–C17). Everything the browser sends is
 * checked again here: every machine with the access service (a selection with one forbidden
 * machine is refused whole, never trimmed), the typed count, and a recent sign-in.
 */

export type CommandContext = {
	database: AppDatabase;
	runner: CommandRunner;
	user: ConsoleUser;
	/** The console session's cookie, for the recent sign-in check. */
	sessionToken: string;
	/** Opens the authenticator key when the recent sign-in check takes a code (SPEC-TWO-FACTOR). */
	secretsKey: Buffer;
	ip: string;
	now: number;
};

export type Refused = { kind: 'refused'; status: 400 | 403 | 404 | 409 | 429; message: string };

export type MachineFacts = {
	id: string;
	name: string;
	osFamily: OsFamily;
	agentVersion: string;
};

/** The machines asked for, every one visible to the person; else the refusal. */
export function visibleMachines(
	context: Pick<CommandContext, 'database' | 'user'>,
	machineIds: readonly string[]
): { kind: 'ok'; machines: MachineFacts[] } | Refused {
	const facts = machineAgentFacts(context.database, machineIds);
	const found: MachineFacts[] = [];
	for (const id of machineIds) {
		const machine = facts.get(id);
		const canSee = permissionsFor(context.database, context.user, id).some(
			(grant) => grant.permission === 'view'
		);
		if (machine === undefined || !canSee) {
			return { kind: 'refused', status: 404, message: 'No machine with this id.' };
		}
		found.push({ id, ...machine });
	}
	return { kind: 'ok', machines: found };
}

/** Why this machine would not run now, or undefined when it would (C8, C15). */
export function skipReasonOf(
	context: Pick<CommandContext, 'database' | 'user'>,
	machine: MachineFacts
): SkipReason | undefined {
	switch (useOf(permissionsFor(context.database, context.user, machine.id), ['run-commands'])) {
		case 'missing':
			return 'no-permission';
		case 'asks-first':
			return 'asks-first';
		case 'allowed':
			break;
	}
	if (machine.osFamily === 'macos') {
		return 'unsupported-system';
	}
	if (agentTooOld(machine.agentVersion)) {
		return 'agent-too-old';
	}
	return isAgentConnected(machine.id) ? undefined : 'offline';
}

/** An agent older than the first that runs commands (C15). */
export function agentTooOld(version: string): boolean {
	return !isAgentVersion(version) || compareAgentVersions(version, FIRST_COMMANDS_AGENT) < 0;
}

/** What Review shows for these machines (C8), and whether a password or code is needed (C10). */
export function planRun(
	context: Pick<CommandContext, 'database' | 'user' | 'sessionToken' | 'now'>,
	machineIds: readonly string[]
): { kind: 'planned'; machines: PlannedMachine[]; signIn: SignInCheck } | Refused {
	const found = visibleMachines(context, machineIds);
	if (found.kind === 'refused') {
		return found;
	}
	return {
		kind: 'planned',
		machines: found.machines.map((machine) => {
			const reason = skipReasonOf(context, machine);
			return {
				id: machine.id,
				name: machine.name,
				osFamily: machine.osFamily,
				plan: reason === undefined ? { kind: 'runs' } : { kind: 'skipped', reason }
			};
		}),
		signIn: signInCheck(
			context.database,
			context.sessionToken,
			context.user.id,
			COMMAND_LIMITS.recentSignInMs,
			context.now
		)
	};
}

/**
 * C10: a recent sign-in, or the password now (an authenticator code with two-factor on,
 * SPEC-TWO-FACTOR 2.7). Approving an assistant's command, or its clean-up, uses it too.
 */
export async function checkRecentSignIn(
	context: Pick<CommandContext, 'database' | 'user' | 'sessionToken' | 'secretsKey' | 'ip' | 'now'>,
	recheck: RecheckRequest
): Promise<Refused | undefined> {
	const refusal = await recheckRefusal(context, 'command', recheck);
	return refusal === undefined
		? undefined
		: { kind: 'refused', status: refusal.status, message: refusal.message };
}

/** Starts a run (C8–C15). Machines skipped at the start are recorded with their reason. */
export async function startRun(
	context: CommandContext,
	request: StartRunRequest
): Promise<{ kind: 'started'; runId: string } | Refused> {
	const found = visibleMachines(context, request.machineIds);
	if (found.kind === 'refused') {
		return found;
	}
	const machines = found.machines.map((machine) => ({
		machine,
		reason: skipReasonOf(context, machine)
	}));
	const forbidden = forbiddenRefusal(machines);
	if (forbidden !== undefined) {
		return forbidden;
	}
	// C9: the count typed in the confirmation, checked here too.
	if (request.confirmCount !== request.machineIds.length) {
		return {
			kind: 'refused',
			status: 400,
			message: `Type ${request.machineIds.length}, the number of machines, to confirm.`
		};
	}
	// C6: one command for each system that will run one, and none for a system that will not.
	const systems = new Set<CommandOsFamily>();
	for (const { machine } of machines) {
		if (machine.osFamily !== 'macos') {
			systems.add(machine.osFamily);
		}
	}
	for (const family of systems) {
		if (!request.scripts.some((script) => script.osFamily === family)) {
			return {
				kind: 'refused',
				status: 400,
				message: `Write a command for the ${commandOsLabel(family)} machines.`
			};
		}
	}
	const extra = request.scripts.find((script) => !systems.has(script.osFamily));
	if (extra !== undefined) {
		return {
			kind: 'refused',
			status: 400,
			message: `No machine in the selection runs ${commandOsLabel(extra.osFamily)}.`
		};
	}
	if (request.rerunOf !== null && findRun(context.database, request.rerunOf) === undefined) {
		return { kind: 'refused', status: 404, message: 'No command run with this id.' };
	}
	const signIn = await checkRecentSignIn(context, request.recheck);
	if (signIn !== undefined) {
		return signIn;
	}

	return beginPersonRun(context, {
		machines,
		scripts: request.scripts,
		timeoutMs: request.timeoutMs,
		rerunOf: request.rerunOf,
		saved: { kind: 'none' }
	});
}

/**
 * C12: a selection with a machine the person may not run on, or whose rule asks first
 * (SPEC-RECHECK part B), is refused whole, naming them.
 */
export function forbiddenRefusal(
	machines: readonly { machine: MachineFacts; reason: SkipReason | undefined }[]
): Refused | undefined {
	const named = (reason: SkipReason): string =>
		machines
			.filter((entry) => entry.reason === reason)
			.map((entry) => entry.machine.name)
			.join(', ');
	const forbidden = named('no-permission');
	if (forbidden !== '') {
		return {
			kind: 'refused',
			status: 403,
			message: `You cannot run commands on ${forbidden}. Take them out of the selection and try again.`
		};
	}
	const asking = named('asks-first');
	return asking === ''
		? undefined
		: { kind: 'refused', status: 409, message: asksFirstMessage(asking) };
}

/**
 * A person's run, every check passed: recorded with the machines skipped at the start and
 * their reasons, audited, and handed to the runner, unless a risky-action rule holds it for
 * another admin first (SPEC-RISKY-ACTIONS RA2). A saved command's run is marked with it
 * (SPEC-SAVED-COMMANDS SC7).
 */
export function beginPersonRun(
	context: CommandContext,
	run: {
		machines: readonly { machine: MachineFacts; reason: SkipReason | undefined }[];
		scripts: CommandScript[];
		timeoutMs: number;
		rerunOf: string | null;
		saved: NewRunSaved;
	}
): { kind: 'started'; runId: string } {
	const runId = crypto.randomUUID();
	const risk = checkCommand(context.database, context.user.id, run.scripts, run.saved, context.now);
	const held = risk.kind === 'held';
	// Offline machines wait their turn: they may be back by then (C15).
	const rows = run.machines.map(({ machine, reason }) =>
		reason === undefined || reason === 'offline'
			? { machineId: machine.id, status: 'waiting' as const, skipReason: null }
			: { machineId: machine.id, status: 'skipped' as const, skipReason: skipReasonLabel(reason) }
	);
	context.database.transaction((transaction) => {
		insertRun(transaction, {
			id: runId,
			startedBy: context.user.id,
			startedAt: context.now,
			timeoutMs: run.timeoutMs,
			rerunOf: run.rerunOf,
			origin: held
				? { kind: 'held', expiresAt: context.now + ASSISTANT_RUN_LIMITS.expiresMs }
				: { kind: 'person' },
			heldRule: held ? risk.rule.id : null,
			saved: run.saved,
			scripts: run.scripts,
			machines: rows
		});
		if (risk.kind !== 'clear') {
			recordRisk(
				transaction,
				risk,
				{
					id: runId,
					userId: context.user.id,
					way: 'command',
					machines: run.machines.map(({ machine }) => machine),
					ip: context.ip
				},
				context.now
			);
		}
		if (held) {
			return;
		}
		auditRunStarted(
			transaction,
			{
				id: runId,
				userId: context.user.id,
				scripts: run.scripts,
				timeoutMs: run.timeoutMs,
				machineCount: rows.length,
				skippedCount: rows.filter((row) => row.status === 'skipped').length,
				rerunOf: run.rerunOf,
				saved: run.saved,
				approval: { kind: 'none' }
			},
			context.now
		);
	});
	// Nothing held reaches a machine before another admin approves it (held-runs.ts).
	if (!held) {
		context.runner.begin(runId, context.ip);
	}
	if (risk.kind !== 'clear') {
		pauseIfTooRisky(context.database, context.user.id, context.ip, context.now);
	}
	return { kind: 'started', runId };
}

/**
 * C17: machines that have not started are cancelled; machines already running finish or reach
 * their time limit. A run still waiting for approval is cancelled whole (SPEC-MCP M21). The
 * person who started the run, or an admin, may cancel it.
 */
export function cancelRun(
	context: Pick<CommandContext, 'database' | 'runner' | 'user' | 'now'>,
	runId: string
): { kind: 'cancelled'; notStarted: number } | Refused {
	const run = findRun(context.database, runId);
	if (run === undefined || !mayCancel(context.user, run.startedBy)) {
		return { kind: 'refused', status: 404, message: 'No command run with this id.' };
	}
	switch (run.status) {
		case 'pending-approval': {
			const machines = machinesOf(context.database, [runId]).length;
			return cancelPendingRun(context, run, 'person', context.user.id)
				? { kind: 'cancelled', notStarted: machines }
				: { kind: 'refused', status: 409, message: 'This request was decided a moment ago.' };
		}
		case 'running':
			if (run.endedAt === null) {
				return {
					kind: 'cancelled',
					notStarted: cancelStartedRun(context, run, 'person', context.user.id)
				};
			}
			return { kind: 'refused', status: 400, message: 'This run has already ended.' };
		case 'finished':
		case 'cancelled':
		case 'denied':
		case 'expired':
			return { kind: 'refused', status: 400, message: 'This run has already ended.' };
	}
}

export function mayCancel(user: ConsoleUser, startedBy: string): boolean {
	return user.role === 'admin' || user.id === startedBy;
}

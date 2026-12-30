import type { ApproveRequest } from '#lib/schemas/commands/approvals.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { permissionsFor, useOf, visibleMachineIds } from '../access/access.ts';
import { recordAudit } from '../audit/audit.ts';
import { ruleText } from '../risk/risk-rules.ts';
import { settleRisk } from '../risk/risk.ts';
import { findUserById, mayAct, toConsoleUser } from '../users/users.ts';
import { mayDecide } from './approvers.ts';
import {
	alreadyDecided,
	approvalSignInRefusal,
	approveRun,
	denyRun,
	stillPending
} from './assistant-runs.ts';
import { auditRunStarted } from './command-audit.ts';
import {
	cancelWaiting,
	findRun,
	machinesOf,
	savedOfRun,
	scriptsOf,
	settlePending,
	type RunRow
} from './command-runs.ts';
import type { CommandContext, Refused } from './commands.ts';
import { commandScriptSchema } from '#lib/schemas/commands/commands.ts';

/**
 * Deciding a person's own command that a risky-action rule holds (SPEC-RISKY-ACTIONS "Holding",
 * RA2, RA3): **security work**. Approving gives nobody new access: it runs as the person who
 * asked, with their permissions, checked here and by the runner at each machine's turn.
 */
const NOT_FOUND: Refused = { kind: 'refused', status: 404, message: 'No request with this id.' };

function decidable(
	context: CommandContext,
	runId: string
): { kind: 'found'; run: RunRow } | Refused {
	const run = findRun(context.database, runId);
	if (run?.requester !== 'person' || !mayDecide(context.database, context.user, run)) {
		return NOT_FOUND;
	}
	const visible = visibleMachineIds(context.database, context.user);
	if (!machinesOf(context.database, [runId]).every((machine) => visible.has(machine.machineId))) {
		return NOT_FOUND;
	}
	return stillPending(context, run) ?? { kind: 'found', run };
}

/** Whether whoever asked may still run it: not stopped since, and allowed on every machine. */
function requesterMay(database: AppDatabase, run: RunRow, machineIds: readonly string[]): boolean {
	const requester = findUserById(database, run.startedBy);
	return (
		mayAct(requester) &&
		machineIds.every(
			(id) =>
				useOf(permissionsFor(database, toConsoleUser(requester), id), ['run-commands']) ===
				'allowed'
		)
	);
}

function audit(
	database: Parameters<typeof recordAudit>[0],
	context: CommandContext,
	run: RunRow,
	kind: 'risky-action-approved' | 'risky-action-denied',
	note: string
): void {
	recordAudit(
		database,
		{
			actor: { kind: 'user', userId: context.user.id },
			kind,
			target: ruleText(database, run.heldRule ?? '').name,
			machineId: null,
			detail: {
				run: run.id,
				'asked by': run.startedByName,
				ip: context.ip,
				...(note === '' ? {} : { note })
			}
		},
		context.now
	);
}

async function approveHeldRun(
	context: CommandContext,
	runId: string,
	request: ApproveRequest
): Promise<{ kind: 'approved'; runId: string } | Refused> {
	const found = decidable(context, runId);
	if (found.kind === 'refused') {
		return found;
	}
	const { run } = found;
	const { database, now } = context;
	const machines = machinesOf(database, [runId]);
	const waiting = machines.filter((machine) => machine.status === 'waiting');
	if (
		!requesterMay(
			database,
			run,
			waiting.map((machine) => machine.machineId)
		)
	) {
		return {
			kind: 'refused',
			status: 409,
			message: `${run.startedByName} may no longer run commands there, so this cannot run.`
		};
	}
	if (request.confirmCount !== machines.length) {
		return {
			kind: 'refused',
			status: 400,
			message: `Type ${String(machines.length)}, the number of machines, to confirm.`
		};
	}
	const scripts = scriptsOf(database, [runId]).map(({ osFamily, shell, command }) =>
		commandScriptSchema.parse({ osFamily, shell, command })
	);
	const signIn = await approvalSignInRefusal(context, run, request.recheck);
	if (signIn !== undefined) {
		return signIn;
	}
	const approved = database.transaction((transaction) => {
		const { timeoutMs } = run;
		const decision = {
			status: 'running' as const,
			decidedBy: context.user.id,
			startedAt: now,
			timeoutMs
		};
		if (!settlePending(transaction, runId, decision, now)) {
			return false;
		}
		settleRisk(transaction, runId, 'approved');
		audit(transaction, context, run, 'risky-action-approved', '');
		auditRunStarted(
			transaction,
			{
				id: runId,
				userId: run.startedBy,
				scripts,
				timeoutMs,
				machineCount: machines.length,
				skippedCount: machines.length - waiting.length,
				rerunOf: run.rerunOf,
				saved: savedOfRun(run),
				approval: {
					kind: 'second-admin',
					approvedBy: context.user.name,
					rule: ruleText(transaction, run.heldRule ?? '').name
				}
			},
			now
		);
		return true;
	});
	if (!approved) {
		return alreadyDecided(context, runId);
	}
	context.runner.begin(runId, context.ip);
	return { kind: 'approved', runId };
}

function denyHeldRun(
	context: CommandContext,
	runId: string,
	note: string
): { kind: 'denied'; runId: string } | Refused {
	const found = decidable(context, runId);
	if (found.kind === 'refused') {
		return found;
	}
	const { run } = found;
	const { database, now } = context;
	const denied = database.transaction((transaction) => {
		const decision = { status: 'denied' as const, decidedBy: context.user.id, note: note.trim() };
		if (!settlePending(transaction, runId, decision, now)) {
			return false;
		}
		cancelWaiting(transaction, runId, now);
		settleRisk(transaction, runId, 'denied');
		audit(transaction, context, run, 'risky-action-denied', note.trim());
		return true;
	});
	if (!denied) {
		return alreadyDecided(context, runId);
	}
	context.runner.announce(runId);
	return { kind: 'denied', runId };
}

const isPersons = (context: CommandContext, runId: string): boolean =>
	findRun(context.database, runId)?.requester === 'person';

/** Approves a pending run: an AI assistant's request, or a person's held command. */
export function approvePending(context: CommandContext, runId: string, request: ApproveRequest) {
	return isPersons(context, runId)
		? approveHeldRun(context, runId, request)
		: approveRun(context, runId, request);
}

/** Denies a pending run of either kind. Nothing runs. */
export function denyPending(context: CommandContext, runId: string, note: string) {
	return isPersons(context, runId)
		? denyHeldRun(context, runId, note)
		: denyRun(context, runId, note);
}

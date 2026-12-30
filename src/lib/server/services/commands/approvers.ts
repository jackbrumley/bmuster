import type { ApprovalsNav, ApprovalSummary } from '#lib/domain/commands/assistant-runs.ts';
import { firstLine } from '#lib/domain/commands/commands.ts';
import { assistantLabel } from '#lib/domain/mcp/mcp.ts';
import { itemsText, totalText } from '#lib/domain/storage/cleanup-requests.ts';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import type { Queryable } from '../../database/connection.ts';
import { machineIdsWith, visibleMachineIds } from '../access/access.ts';
import { pendingCleanupRequests, type CleanupRequestRow } from '../machines/cleanup-requests.ts';
import { findGrant } from '../oauth/grants.ts';
import {
	connectEligibility,
	inApproverGroup,
	mcpEnabled,
	readApproverSettings
} from '../oauth/mcp-settings.ts';
import { pendingFileActionsFor } from '../risk/held-files.ts';
import { ruleText } from '../risk/risk-rules.ts';
import { riskMode } from '../risk/risk.ts';
import { mayDecideHeld } from '../risk/second-admin.ts';
import { machinesOf, pendingRuns, scriptsOf, type RunRow } from './command-runs.ts';

/**
 * Who may decide an AI assistant's request (SPEC-MCP M19, M26): by the setting `mcp.approvers`,
 * the person it acts as, the approvers group, or both. Approving also needs `run-commands` on every
 * machine (`files` for a clean-up, M54) and a recent sign-in, checked when the person approves
 * (assistant-runs.ts, cleanup-requests.ts); this decides who sees a request on the Approvals page
 * and in the notice.
 */

/** Whether the setting lets this person decide this run. */
export function approverByMode(
	database: Queryable,
	user: ConsoleUser,
	run: { startedBy: string }
): boolean {
	const approvers = readApproverSettings(database);
	const isRequester = user.id === run.startedBy;
	switch (approvers.mode) {
		case 'requester':
			return isRequester;
		case 'requester-or-group':
			return isRequester || inApproverGroup(database, approvers, user.id);
		case 'group-only':
			return inApproverGroup(database, approvers, user.id);
	}
}

/** The same, for a run a risky-action rule may hold: then another admin decides (SPEC-RISKY-ACTIONS). */
export function mayDecide(
	database: Queryable,
	user: ConsoleUser,
	run: { startedBy: string; heldRule: string | null }
): boolean {
	return run.heldRule === null
		? approverByMode(database, user, run)
		: mayDecideHeld(database, user, run.startedBy);
}

/** Pending requests this person may decide and can see every machine of, newest first. */
export function pendingFor(database: Queryable, user: ConsoleUser): RunRow[] {
	const runs = pendingRuns(database).filter((run) => mayDecide(database, user, run));
	if (runs.length === 0) {
		return [];
	}
	const visible = visibleMachineIds(database, user);
	const machines = machinesOf(
		database,
		runs.map((run) => run.id)
	);
	return runs.filter((run) =>
		machines
			.filter((machine) => machine.runId === run.id)
			.every((machine) => visible.has(machine.machineId))
	);
}

/** One request as the Approvals page and the live notice show it. */
export function approvalSummaries(database: Queryable, runs: readonly RunRow[]): ApprovalSummary[] {
	const ids = runs.map((run) => run.id);
	const machines = machinesOf(database, ids);
	const scripts = scriptsOf(database, ids);
	return runs.map((run) => {
		const grant = run.oauthGrantId === null ? undefined : findGrant(database, run.oauthGrantId);
		return {
			kind: 'command',
			runId: run.id,
			requestedBy: run.startedByName,
			assistant:
				run.requester === 'person'
					? null
					: grant === undefined
						? 'an AI assistant'
						: assistantLabel(grant.assistant),
			heldRule: run.heldRule === null ? null : ruleText(database, run.heldRule).name,
			machineNames: machines
				.filter((machine) => machine.runId === run.id)
				.map((machine) => machine.machineName),
			firstLine: firstLine(scripts.find((script) => script.runId === run.id)?.command ?? ''),
			requestedIso: run.startedAt.toISOString(),
			expiresIso: (run.expiresAt ?? run.startedAt).toISOString()
		};
	});
}

/** Clean-up requests this person may decide and can see the machine of, newest first (M54). */
export function pendingCleanupsFor(database: Queryable, user: ConsoleUser): CleanupRequestRow[] {
	const requests = pendingCleanupRequests(database).filter((request) =>
		approverByMode(database, user, { startedBy: request.userId })
	);
	if (requests.length === 0) {
		return [];
	}
	const visible = visibleMachineIds(database, user);
	return requests.filter((request) => visible.has(request.machineId));
}

/** Clean-up requests as the Approvals page and the live notice show them. */
export function cleanupSummaries(
	database: Queryable,
	requests: readonly CleanupRequestRow[]
): ApprovalSummary[] {
	return requests.map((request) => {
		const grant = findGrant(database, request.oauthGrantId);
		return {
			kind: 'clean-up',
			requestId: request.id,
			requestedBy: request.userName,
			assistant: grant === undefined ? 'an AI assistant' : assistantLabel(grant.assistant),
			machineNames: [request.machineName],
			items: itemsText(request.items),
			total: totalText(request.sizes),
			requestedIso: request.requestedAt.toISOString(),
			expiresIso: request.expiresAt.toISOString()
		};
	});
}

/** How many requests of any kind wait for this person, and the newest, for the notice. */
function waiting(database: Queryable, user: ConsoleUser): ApprovalsNav {
	const runs = pendingFor(database, user);
	const cleanups = pendingCleanupsFor(database, user);
	const files = pendingFileActionsFor(database, user);
	const [newest] = [
		...approvalSummaries(database, runs.slice(0, 1)),
		...cleanupSummaries(database, cleanups.slice(0, 1)),
		...files.slice(0, 1)
	].sort((one, other) => other.requestedIso.localeCompare(one.requestedIso));
	return {
		kind: 'shown',
		pending: runs.length + cleanups.length + files.length,
		newest: newest ?? null
	};
}

/**
 * The Approvals entry in the navigation (M26): shown to people who may run commands or use files
 * somewhere (what approving a command or a clean-up needs) and whom the setting lets approve (the
 * people who may connect an assistant, the approvers group, or both), with how many requests wait
 * for them.
 */
export function approvalsNav(database: Queryable, user: ConsoleUser): ApprovalsNav {
	// Every admin may have to decide on what a risky-action rule holds.
	if (user.role === 'admin' && riskMode(database) === 'on') {
		return waiting(database, user);
	}
	if (
		!mcpEnabled(database) ||
		(machineIdsWith(database, user, 'run-commands').size === 0 &&
			machineIdsWith(database, user, 'files').size === 0)
	) {
		return { kind: 'hidden' };
	}
	const approvers = readApproverSettings(database);
	const asRequester = connectEligibility(database, user.id).kind === 'eligible';
	const inGroup = inApproverGroup(database, approvers, user.id);
	const shown =
		approvers.mode === 'requester'
			? asRequester
			: approvers.mode === 'requester-or-group'
				? asRequester || inGroup
				: inGroup;
	return shown ? waiting(database, user) : { kind: 'hidden' };
}

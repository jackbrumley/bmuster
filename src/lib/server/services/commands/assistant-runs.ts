import {
	ASSISTANT_RUN_LIMITS,
	hasBidiControls,
	machineNamesText,
	type ApprovalMachine
} from '#lib/domain/commands/assistant-runs.ts';
import {
	COMMAND_SHELLS,
	commandOsLabel,
	firstLine,
	type CommandOsFamily,
	type CommandScript,
	type CommandShell
} from '#lib/domain/commands/commands.ts';
import { assistantLabel } from '#lib/domain/mcp/mcp.ts';
import type { ApproveRequest } from '#lib/schemas/commands/approvals.ts';
import { commandScriptSchema } from '#lib/schemas/commands/commands.ts';
import type { AppDatabase } from '../../database/connection.ts';
import {
	askingFirst,
	asksFirstMessage,
	machineIdsWith,
	permissionsFor,
	viewingOnlyReason,
	visibleMachineIds
} from '../access/access.ts';
import { isAgentConnected } from '../agents/live-agents.ts';
import { activeMachineNames, machineAgentFacts } from '../machines/machine-views.ts';
import { raiseNotification } from '../notifications/events.ts';
import { findGrant, viaDetail } from '../oauth/grants.ts';
import { mcpEnabled } from '../oauth/mcp-settings.ts';
import type { McpPrincipal } from '../oauth/tokens.ts';
import { findUserById, toConsoleUser, mayAct } from '../users/users.ts';
import {
	checkCommand,
	checkEdit,
	pauseIfTooRisky,
	recordRisk,
	settleRisk,
	type RiskCheck
} from '../risk/risk.ts';
import { mayDecide } from './approvers.ts';
import { newCodeRefusal, proofForHeld } from '../risk/second-admin.ts';
import { expireRun, settleEndedGrantRuns } from './assistant-pending.ts';
import { auditRunDenied, auditRunRequested, auditRunStarted } from './command-audit.ts';
import type { CommandRunner } from './command-runner.ts';
import {
	cancelWaiting,
	findRun,
	insertRun,
	machinesOf,
	markSkipped,
	pendingCountOf,
	recordEdit,
	savedOfRun,
	scriptsOf,
	settlePending,
	type NewRunSaved,
	type RunRow
} from './command-runs.ts';
import { agentTooOld, checkRecentSignIn, type CommandContext, type Refused } from './commands.ts';

/**
 * Commands an AI assistant asks for (SPEC-MCP M17–M22). Security work: `run_command` only
 * creates a Commands run waiting for approval; nothing reaches an agent until a person approves
 * it in the console, with their own session, a recent sign-in and `run-commands` on every
 * machine. Approving starts it through the one Commands runner, as the approver.
 */

export type AssistantContext = {
	database: AppDatabase;
	runner: CommandRunner;
	principal: McpPrincipal;
	now: number;
};

export type AssistantRequest = {
	machines: string[];
	shell: CommandShell;
	command: string;
	timeoutSeconds: number;
	reason: string;
};

export type Requested = {
	kind: 'requested';
	runId: string;
	expiresAt: number;
	machines: ApprovalMachine[];
};

export type ToolRefusal = { kind: 'refused'; message: string };

export function refuse(message: string): ToolRefusal {
	return { kind: 'refused', message };
}

function namesOf(names: ReadonlyMap<string, string>, machineIds: readonly string[]): string {
	return machineIds.map((id) => names.get(id) ?? 'a removed machine').join(', ');
}

/** For whoever approves: it is the requester's rule that asks first, not their own. */
function askedForRefusal(
	requester: string,
	names: ReadonlyMap<string, string>,
	machineIds: readonly string[]
): string {
	return `${requester}'s AI commands on ${namesOf(names, machineIds)} asks the person at the screen first, and BMuster cannot ask yet.`;
}

/**
 * The machines named, each by id or by a name no other machine open to AI shares (the machines
 * list_machines shows). A machine without `ai-commands` refuses the whole call, naming it, and
 * says so plainly when it is open to AI for viewing only (M17, M38).
 */
export function resolveMachines(
	context: AssistantContext,
	wanted: readonly string[]
): { kind: 'ok'; ids: string[] } | ToolRefusal {
	const allowed = machineIdsWith(context.database, context.principal.user, 'ai-commands');
	const viewable = machineIdsWith(context.database, context.principal.user, 'ai-view');
	const names = activeMachineNames(context.database);
	const ids: string[] = [];
	for (const raw of wanted) {
		const name = raw.trim();
		const matching = viewable.has(name)
			? [name]
			: [...viewable].filter((id) => (names.get(id) ?? '').toLowerCase() === name.toLowerCase());
		const [only] = matching;
		if (matching.length > 1) {
			return refuse(`More than one machine is called ${name}. Use its id from list_machines.`);
		}
		if (only === undefined) {
			return refuse(
				`${name} is not open to AI commands for you, so nothing was asked. Use list_machines to see the machines that are.`
			);
		}
		if (!allowed.has(only)) {
			return refuse(
				`${viewingOnlyReason(context.database, context.principal.user, { id: only, name: names.get(only) ?? name })} Nothing was asked.`
			);
		}
		ids.push(only);
	}
	if (new Set(ids).size !== ids.length) {
		return refuse('A machine is named twice. Name each machine once.');
	}
	const asking = askingFirst(context.database, context.principal.user, ids, ['ai-commands']);
	if (asking.length > 0) {
		return refuse(`${asksFirstMessage(namesOf(names, asking))} Nothing was asked.`);
	}
	return { kind: 'ok', ids };
}

function familyOf(shell: CommandShell): CommandOsFamily {
	return COMMAND_SHELLS.windows.some((candidate) => candidate === shell) ? 'windows' : 'linux';
}

/** What happens to each machine if the request is approved now. */
export function machinePlans(
	database: AppDatabase,
	machineIds: readonly string[]
): ApprovalMachine[] {
	const facts = machineAgentFacts(database, machineIds);
	return machineIds.flatMap((id): ApprovalMachine[] => {
		const machine = facts.get(id);
		if (machine === undefined) {
			return [];
		}
		const plan = agentTooOld(machine.agentVersion)
			? 'agent-too-old'
			: isAgentConnected(id)
				? 'runs'
				: 'offline';
		return [{ id, name: machine.name, plan }];
	});
}

/**
 * `run_command` (M17): checks, then a Commands run waiting for approval. Nothing is sent to any
 * agent. The request is audited, the approvers' consoles are told, and an email goes out if a
 * notification rule asks for one.
 */
export function requestAssistantRun(
	context: AssistantContext,
	request: AssistantRequest
): Requested | ToolRefusal {
	const { database, principal, now } = context;
	if (request.machines.length < 1 || request.machines.length > ASSISTANT_RUN_LIMITS.maxMachines) {
		return refuse(`Ask for 1 to ${String(ASSISTANT_RUN_LIMITS.maxMachines)} machines in one call.`);
	}
	const resolved = resolveMachines(context, request.machines);
	if (resolved.kind === 'refused') {
		return resolved;
	}
	const family = familyOf(request.shell);
	const facts = machineAgentFacts(database, resolved.ids);
	for (const id of resolved.ids) {
		const machine = facts.get(id);
		if (machine === undefined) {
			return refuse('A machine was removed. Use list_machines to see the machines open to you.');
		}
		if (machine.osFamily === 'macos') {
			return refuse(`${machine.name} runs macOS. Commands run on Windows and Linux only.`);
		}
		if (machine.osFamily !== family) {
			return refuse(
				`${machine.name} runs ${commandOsLabel(machine.osFamily)}, and ${request.shell} is a ${commandOsLabel(family)} shell. Ask for Windows and Linux machines in separate calls, each with its own shell.`
			);
		}
	}
	const script = commandScriptSchema.safeParse({
		osFamily: family,
		shell: request.shell,
		command: request.command
	});
	if (!script.success) {
		return refuse(script.error.issues[0]?.message ?? 'The command is not valid.');
	}
	if (hasBidiControls(request.command)) {
		return refuse(
			'The command has text-direction control characters, which make it read differently from what runs. Write it without them.'
		);
	}
	const saved = { kind: 'none' as const };
	return holdForApproval(context, {
		machineIds: resolved.ids,
		script: script.data,
		timeoutMs: request.timeoutSeconds * 1000,
		reason: request.reason,
		saved,
		whyApproval: '',
		risk: checkCommand(database, principal.user.id, [script.data], saved, now)
	});
}

/**
 * A request every check allowed, held for a person's approval (M17): a Commands run waiting
 * for approval, audited, the approvers' consoles told, and an email if a rule asks for one.
 * A saved command an assistant may not run unattended comes here too, with why
 * (SPEC-SAVED-COMMANDS SC17).
 */
export function holdForApproval(
	context: AssistantContext,
	request: {
		machineIds: string[];
		script: CommandScript;
		timeoutMs: number;
		reason: string;
		saved: NewRunSaved;
		whyApproval: string;
		/** What the rules found in it: looked at once, since looking around is counted. */
		risk: RiskCheck;
	}
): Requested | ToolRefusal {
	const { database, principal, now } = context;
	if (pendingCountOf(database, principal.user.id) >= ASSISTANT_RUN_LIMITS.maxPending) {
		return refuse(
			`${String(ASSISTANT_RUN_LIMITS.maxPending)} requests already wait for approval. Wait for a decision, or withdraw one with cancel_command.`
		);
	}
	const runId = crypto.randomUUID();
	const expiresAt = now + ASSISTANT_RUN_LIMITS.expiresMs;
	const plans = machinePlans(database, request.machineIds);
	const { risk } = request;
	const ip = findGrant(database, principal.grantId)?.lastIp ?? '';
	const via = viaDetail(principal.assistant, principal.clientId);
	database.transaction((transaction) => {
		insertRun(transaction, {
			id: runId,
			startedBy: principal.user.id,
			startedAt: now,
			timeoutMs: request.timeoutMs,
			rerunOf: null,
			origin: { kind: 'assistant', grantId: principal.grantId, reason: request.reason, expiresAt },
			heldRule: risk.kind === 'held' ? risk.rule.id : null,
			saved: request.saved,
			scripts: [request.script],
			machines: request.machineIds.map((machineId) => ({
				machineId,
				status: 'waiting',
				skipReason: null
			}))
		});
		if (risk.kind !== 'clear') {
			recordRisk(
				transaction,
				risk,
				{ id: runId, userId: principal.user.id, way: 'assistant', machines: plans, ip },
				now
			);
		}
		auditRunRequested(
			transaction,
			{
				runId,
				userId: principal.user.id,
				via,
				machines: plans.map((plan) => ({ id: plan.id, name: plan.name })),
				shell: request.script.shell,
				command: request.script.command,
				timeoutMs: request.timeoutMs,
				reason: request.reason,
				saved: request.saved,
				whyApproval: request.whyApproval
			},
			now
		);
		const [first] = request.machineIds;
		if (first !== undefined) {
			raiseNotification(
				transaction,
				{
					kind: 'command-approval-requested',
					machineId: first,
					detail: {
						runId,
						machines: machineNamesText(plans.map((plan) => plan.name)),
						requestedBy: principal.user.name,
						assistant: assistantLabel(principal.assistant),
						firstLine:
							request.saved.kind === 'saved'
								? `Saved command: ${request.saved.name}`
								: firstLine(request.script.command)
					}
				},
				now
			);
		}
	});
	if (risk.kind !== 'clear') {
		pauseIfTooRisky(database, principal.user.id, ip, now);
	}
	return { kind: 'requested', runId, expiresAt, machines: plans };
}

const NOT_FOUND: Refused = { kind: 'refused', status: 404, message: 'No request with this id.' };

/** The run, if this person may decide it: the setting lets them, and they can see every machine. */
function decidableRun(
	context: CommandContext,
	runId: string
): { kind: 'found'; run: RunRow } | Refused {
	const run = findRun(context.database, runId);
	if (run?.requester !== 'assistant' || !mayDecide(context.database, context.user, run)) {
		return NOT_FOUND;
	}
	const visible = visibleMachineIds(context.database, context.user);
	if (!machinesOf(context.database, [runId]).every((machine) => visible.has(machine.machineId))) {
		return NOT_FOUND;
	}
	return { kind: 'found', run };
}

/** Why a run that is no longer pending cannot be decided: who decided it, or what ended it. */
export function alreadyDecided(context: CommandContext, runId: string): Refused {
	const run = findRun(context.database, runId);
	const by =
		run?.decidedBy === null || run?.decidedBy === undefined
			? undefined
			: findUserById(context.database, run.decidedBy)?.name;
	switch (run?.status) {
		case 'expired':
			return {
				kind: 'refused',
				status: 409,
				message: 'This request expired without a decision. The assistant was told.'
			};
		case 'cancelled':
			if (by === undefined) {
				return { kind: 'refused', status: 409, message: 'This request was withdrawn.' };
			}
			break;
		case undefined:
		case 'pending-approval':
		case 'running':
		case 'finished':
		case 'denied':
			break;
	}
	return {
		kind: 'refused',
		status: 409,
		message: `Already decided by ${by ?? 'someone else'}.`
	};
}

/** Checks a pending run is still pending: expired first if its time passed. */
export function stillPending(context: CommandContext, run: RunRow): Refused | undefined {
	expireRun(context, run.id);
	return findRun(context.database, run.id)?.status === 'pending-approval'
		? undefined
		: alreadyDecided(context, run.id);
}

/** M18: the assistant may still ask: MCP on, the grant live, `ai-commands` on every machine. */
function requesterRefusal(
	context: CommandContext,
	run: RunRow,
	machineIds: string[]
): Refused | undefined {
	const grant =
		run.oauthGrantId === null ? undefined : findGrant(context.database, run.oauthGrantId);
	if (!mcpEnabled(context.database) || grant?.endedAt !== null) {
		settleEndedGrantRuns(context);
		return {
			kind: 'refused',
			status: 409,
			message: 'The assistant is no longer connected, so this request cannot run.'
		};
	}
	const requester = findUserById(context.database, run.startedBy);
	if (!mayAct(requester)) {
		return {
			kind: 'refused',
			status: 409,
			message: 'The person the assistant acts as was disabled or paused.'
		};
	}
	const names = activeMachineNames(context.database);
	const lacking = machineIds.filter(
		(id) =>
			!permissionsFor(context.database, toConsoleUser(requester), id).some(
				(granted) => granted.permission === 'ai-commands'
			)
	);
	if (lacking.length > 0) {
		return {
			kind: 'refused',
			status: 403,
			message: `An assistant may no longer ask to run commands as ${requester.name} on ${namesOf(names, lacking)}. It needs AI commands to be allowed there, and ${requester.name} to hold Run commands.`
		};
	}
	const asking = askingFirst(context.database, toConsoleUser(requester), machineIds, [
		'ai-commands'
	]);
	return asking.length === 0
		? undefined
		: { kind: 'refused', status: 409, message: askedForRefusal(requester.name, names, asking) };
}

/** What was held is approved as it is; and nobody edits a request into something held (RA2). */
function editRefusal(
	context: CommandContext,
	run: RunRow,
	edited: boolean,
	script: CommandScript
): Refused | undefined {
	if (!edited) {
		return undefined;
	}
	if (run.heldRule !== null) {
		return {
			kind: 'refused',
			status: 400,
			message: 'A held command is approved as it is: it cannot be edited here.'
		};
	}
	const { database, user, now } = context;
	const risk = checkEdit(database, script);
	if (risk.kind === 'watched') {
		const plans = machinePlans(
			database,
			machinesOf(database, [run.id]).map((machine) => machine.machineId)
		);
		recordRisk(
			database,
			risk,
			{
				id: crypto.randomUUID(),
				userId: user.id,
				way: 'command',
				machines: plans,
				ip: context.ip
			},
			now
		);
	}
	return risk.kind === 'held'
		? {
				kind: 'refused',
				status: 409,
				message: `Your edit matches the rule “${risk.rule.name}”. ${risk.rule.reason} Run it yourself from Commands, where another admin approves it.`
			}
		: undefined;
}

/** A recent sign-in; for a held run of the only admin's own, a new code (SPEC-RISKY-ACTIONS). */
export async function approvalSignInRefusal(
	context: CommandContext,
	run: RunRow,
	recheck: ApproveRequest['recheck']
): Promise<Refused | undefined> {
	if (run.heldRule === null) {
		return checkRecentSignIn(context, recheck);
	}
	const held = { requesterId: run.startedBy, askedAt: run.startedAt.getTime() };
	const proof = proofForHeld(context.database, context.user, held);
	switch (proof.kind) {
		case 'refused':
			return { kind: 'refused', status: 403, message: proof.message };
		case 'new-code':
			return newCodeRefusal(context, recheck);
		case 'recent-sign-in':
			return checkRecentSignIn(context, recheck);
	}
}

/**
 * Approve, or Edit then approve (M18–M20). Every check is made again here; the decision is one
 * conditional write, so two people deciding at once settle on one. The run then starts through
 * the Commands runner as the approver: each ticket names them and carries their permissions.
 */
export async function approveRun(
	context: CommandContext,
	runId: string,
	request: ApproveRequest
): Promise<{ kind: 'approved'; runId: string } | Refused> {
	const found = decidableRun(context, runId);
	if (found.kind === 'refused') {
		return found;
	}
	const run = found.run;
	const pending = stillPending(context, run);
	if (pending !== undefined) {
		return pending;
	}
	const machineIds = machinesOf(context.database, [runId]).map((machine) => machine.machineId);
	const requester = requesterRefusal(context, run, machineIds);
	if (requester !== undefined) {
		return requester;
	}
	const names = activeMachineNames(context.database);
	const forbidden = machineIds.filter(
		(id) =>
			!permissionsFor(context.database, context.user, id).some(
				(granted) => granted.permission === 'run-commands'
			)
	);
	if (forbidden.length > 0) {
		return {
			kind: 'refused',
			status: 403,
			message: `You cannot run commands on ${namesOf(names, forbidden)}, so you cannot approve this. Someone who can must approve it.`
		};
	}
	const asking = askingFirst(context.database, context.user, machineIds, ['run-commands']);
	if (asking.length > 0) {
		return { kind: 'refused', status: 409, message: asksFirstMessage(namesOf(names, asking)) };
	}
	if (request.confirmCount !== machineIds.length) {
		return {
			kind: 'refused',
			status: 400,
			message: `Type ${String(machineIds.length)}, the number of machines, to confirm.`
		};
	}
	const [stored] = scriptsOf(context.database, [runId]);
	if (stored === undefined) {
		throw new Error(`Command run ${runId} has no command`);
	}
	if (
		run.savedCommandId !== null &&
		(request.command !== stored.command || request.timeoutMs !== run.timeoutMs)
	) {
		return {
			kind: 'refused',
			status: 400,
			message: 'A saved command is approved as it is: it cannot be edited here.'
		};
	}
	const script = commandScriptSchema.safeParse({
		osFamily: stored.osFamily,
		shell: stored.shell,
		command: request.command
	});
	if (!script.success) {
		return {
			kind: 'refused',
			status: 400,
			message: script.error.issues[0]?.message ?? 'The command is not valid.'
		};
	}
	if (hasBidiControls(request.command)) {
		return {
			kind: 'refused',
			status: 400,
			message: 'The command has text-direction control characters. Remove them.'
		};
	}
	const edited = request.command !== stored.command || request.timeoutMs !== run.timeoutMs;
	const risky = editRefusal(context, run, edited, script.data);
	if (risky !== undefined) {
		return risky;
	}
	const signIn = await approvalSignInRefusal(context, run, request.recheck);
	if (signIn !== undefined) {
		return signIn;
	}
	const grant =
		run.oauthGrantId === null ? undefined : findGrant(context.database, run.oauthGrantId);
	const plans = machinePlans(context.database, machineIds);
	const approved = context.database.transaction((transaction) => {
		const won = settlePending(
			transaction,
			runId,
			{
				status: 'running',
				decidedBy: context.user.id,
				startedAt: context.now,
				timeoutMs: request.timeoutMs
			},
			context.now
		);
		if (!won) {
			return false;
		}
		if (edited) {
			recordEdit(transaction, runId, {
				command: request.command,
				requestedCommand: stored.command,
				requestedTimeoutMs: run.timeoutMs
			});
		}
		settleRisk(transaction, runId, 'approved');
		for (const plan of plans) {
			if (plan.plan === 'agent-too-old') {
				markSkipped(transaction, runId, plan.id, 'Agent too old (update first)', context.now);
			}
		}
		auditRunStarted(
			transaction,
			{
				id: runId,
				userId: context.user.id,
				scripts: [script.data],
				timeoutMs: request.timeoutMs,
				machineCount: machineIds.length,
				skippedCount: plans.filter((plan) => plan.plan === 'agent-too-old').length,
				rerunOf: null,
				saved: savedOfRun(run),
				approval: {
					kind: 'approved',
					requestedBy: run.startedByName,
					assistant: grant === undefined ? 'an AI assistant' : assistantLabel(grant.assistant),
					edit: edited
						? { kind: 'edited', requestedCommand: stored.command }
						: { kind: 'unchanged' }
				}
			},
			context.now
		);
		return true;
	});
	if (!approved) {
		return alreadyDecided(context, runId);
	}
	context.runner.begin(runId, context.ip);
	return { kind: 'approved', runId };
}

/** Deny, with a note the assistant reads (M20). Nothing runs. */
export function denyRun(
	context: CommandContext,
	runId: string,
	note: string
): { kind: 'denied'; runId: string } | Refused {
	const found = decidableRun(context, runId);
	if (found.kind === 'refused') {
		return found;
	}
	const run = found.run;
	const pending = stillPending(context, run);
	if (pending !== undefined) {
		return pending;
	}
	const grant =
		run.oauthGrantId === null ? undefined : findGrant(context.database, run.oauthGrantId);
	const machineNames = machinesOf(context.database, [runId]).map((machine) => machine.machineName);
	const denied = context.database.transaction((transaction) => {
		if (
			!settlePending(
				transaction,
				runId,
				{ status: 'denied', decidedBy: context.user.id, note: note.trim() },
				context.now
			)
		) {
			return false;
		}
		cancelWaiting(transaction, runId, context.now);
		settleRisk(transaction, runId, 'denied');
		auditRunDenied(
			transaction,
			{
				runId,
				approverId: context.user.id,
				requestedBy: run.startedByName,
				assistant: grant === undefined ? 'an AI assistant' : assistantLabel(grant.assistant),
				machineNames,
				note: note.trim()
			},
			context.now
		);
		return true;
	});
	if (!denied) {
		return alreadyDecided(context, runId);
	}
	context.runner.announce(runId);
	return { kind: 'denied', runId };
}

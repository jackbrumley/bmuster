import { assistantLabel } from '#lib/domain/mcp/mcp.ts';
import {
	COMMAND_LIMITS,
	emptyCounts,
	type CommandScript,
	type RunCounts
} from '#lib/domain/commands/commands.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { permissionsFor, useOf } from '../access/access.ts';
import { isAgentConnected } from '../agents/live-agents.ts';
import { activeMachineBasics } from '../machines/machine-views.ts';
import type { Relay } from '../sessions/relay.ts';
import { findGrant, viaDetail } from '../oauth/grants.ts';
import { mcpEnabled } from '../oauth/mcp-settings.ts';
import { findUserById, toConsoleUser, mayAct } from '../users/users.ts';
import { auditMachineResult, auditRunEnded } from './command-audit.ts';
import { unattendedRefusal } from './saved-command-assistant.ts';
import { runOnMachine, type LiveStreams } from './command-exec.ts';
import {
	endRun,
	finishMachine,
	findRun,
	machinesOf,
	markNotRun,
	markRunning,
	scriptsOf,
	waitingMachines
} from './command-runs.ts';

/** Why a machine is skipped when its rule changed to ask first before its turn. */
const ASKS_FIRST = 'The access rule now asks the person at the screen first.';

/**
 * Runs live on the server (SPEC-COMMANDS C14–C17): each run starts at most 10 machines at a
 * time and the next as each finishes, so a bad command never reaches every machine in the same
 * second. Every machine is checked again when its turn comes: still there, still online, its
 * owner still allowed. Closing the browser does nothing to a run; listeners hear each change
 * (the results page's live updates).
 */

export type RunnerDeps = {
	database: AppDatabase;
	relay: Relay;
	secretsKey: Buffer;
	clock: () => number;
};

/**
 * An assistant's run (SPEC-MCP M18) is checked again at each machine's turn: the person it acts
 * as still holds `ai-commands` there, the assistant is still connected, and AI assistants are on.
 */
type RunOrigin =
	| { kind: 'person' }
	| {
			kind: 'assistant';
			grantId: string;
			label: string;
			via: Record<string, string>;
			/**
			 * A saved command run without approval (SPEC-SAVED-COMMANDS SC17): it runs as the person,
			 * and every unattended condition is checked again at each machine's turn (SC19).
			 */
			unattended:
				| { kind: 'no' }
				| { kind: 'yes'; savedCommandId: string | null; savedCommandVersion: number | null };
	  };

type ActiveRun = {
	running: number;
	startedBy: string;
	/** Whose permissions the tickets carry: the approver for an assistant's run, else the starter. */
	runAs: string;
	origin: RunOrigin;
	startedAt: number;
	timeoutMs: number;
	scripts: CommandScript[];
	ip: string;
};

/**
 * A machine's command while it runs (SPEC-COMMANDS C22, SPEC-MCP M44): its output so far, read
 * from the exec buffers themselves, when it started and when output last came. It is there from
 * the start until the result is saved; readers then read the stored output.
 */
export type LiveOutput = { startedAt: number; lastOutputAt: number | null } & LiveStreams;

/** What the run views need from the runner: the live output of a run's machine. */
export type LiveOutputs = Pick<CommandRunner, 'liveOutput'>;

export type CommandRunner = ReturnType<typeof createCommandRunner>;

function liveKey(runId: string, machineId: string): string {
	return `${runId}/${machineId}`;
}

export function createCommandRunner(deps: RunnerDeps) {
	const { database, relay, secretsKey, clock } = deps;
	const active = new Map<string, ActiveRun>();
	const live = new Map<string, LiveOutput>();
	const listeners = new Set<(runId: string) => void>();
	const outputListeners = new Set<(runId: string, machineId: string) => void>();

	function changed(runId: string): void {
		for (const listener of listeners) {
			listener(runId);
		}
	}

	function outputCame(runId: string, machineId: string): void {
		const entry = live.get(liveKey(runId, machineId));
		if (entry !== undefined) {
			entry.lastOutputAt = clock();
		}
		for (const listener of outputListeners) {
			listener(runId, machineId);
		}
	}

	function countsOf(runId: string): RunCounts {
		const counts = emptyCounts();
		for (const row of machinesOf(database, [runId])) {
			counts[row.status] += 1;
		}
		return counts;
	}

	/** The run is over once nothing waits or runs: it ends, with its totals audited. */
	function endIfDone(runId: string, run: ActiveRun): void {
		if (run.running > 0 || waitingMachines(database, runId).length > 0) {
			return;
		}
		active.delete(runId);
		const now = clock();
		const status = findRun(database, runId)?.status === 'cancelled' ? 'cancelled' : 'finished';
		endRun(database, runId, status, now);
		auditRunEnded(
			database,
			{
				runId,
				startedBy: run.startedBy,
				counts: countsOf(runId),
				durationMs: now - run.startedAt,
				via: viaOf(run)
			},
			now
		);
	}

	/** A machine whose turn came but which will not run. */
	function notRun(
		runId: string,
		run: ActiveRun,
		machine: { id: string; name: string },
		status: 'offline' | 'skipped',
		reason: string | null
	): void {
		const now = clock();
		markNotRun(database, runId, machine.id, status, reason, now);
		auditMachineResult(
			database,
			{
				runId,
				userId: run.startedBy,
				machineId: machine.id,
				machineName: machine.name,
				status,
				reason,
				exitCode: null,
				durationMs: null,
				outputBytes: null,
				outputSha256: null,
				sessionId: null,
				observed: { kind: 'not-run' },
				via: viaOf(run)
			},
			now
		);
	}

	/** Why an assistant's run may no longer go ahead on this machine, or undefined when it may. */
	function assistantRefusal(run: ActiveRun, machineId: string): string | undefined {
		if (run.origin.kind === 'person') {
			return undefined;
		}
		if (!mcpEnabled(database)) {
			return 'AI assistants were turned off before its turn.';
		}
		if (findGrant(database, run.origin.grantId)?.endedAt !== null) {
			return 'The assistant was disconnected before its turn.';
		}
		const requester = findUserById(database, run.startedBy);
		if (!mayAct(requester)) {
			return 'The person the assistant acts as was disabled or paused.';
		}
		switch (useOf(permissionsFor(database, toConsoleUser(requester), machineId), ['ai-commands'])) {
			case 'missing':
				return 'AI commands, or the person’s Run commands, was taken away before its turn.';
			case 'asks-first':
				return ASKS_FIRST;
			case 'allowed':
				break;
		}
		return run.origin.unattended.kind === 'yes'
			? unattendedRefusal(database, run.origin.unattended, machineId)
			: undefined;
	}

	/** Starts one machine, or records why it cannot start. */
	function launch(runId: string, run: ActiveRun, machineId: string): void {
		const basics = activeMachineBasics(database, machineId);
		const name = basics?.name ?? 'Removed machine';
		const machine = { id: machineId, name };
		if (basics === undefined) {
			notRun(runId, run, machine, 'skipped', 'The machine was removed.');
			return;
		}
		const owner = findUserById(database, run.runAs);
		if (!mayAct(owner)) {
			notRun(
				runId,
				run,
				machine,
				'skipped',
				run.origin.kind === 'person'
					? 'The person who started the run was disabled or paused.'
					: run.origin.unattended.kind === 'yes'
						? 'The person the assistant acts as was disabled or paused.'
						: 'The person who approved the run was disabled or paused.'
			);
			return;
		}
		const refusal = assistantRefusal(run, machineId);
		if (refusal !== undefined) {
			notRun(runId, run, machine, 'skipped', refusal);
			return;
		}
		const user = toConsoleUser(owner);
		const grants = permissionsFor(database, user, machineId);
		const use = useOf(grants, ['run-commands']);
		if (use !== 'allowed') {
			const why = use === 'missing' ? 'Run commands was taken away before its turn.' : ASKS_FIRST;
			notRun(runId, run, machine, 'skipped', why);
			return;
		}
		const script = run.scripts.find((candidate) => candidate.osFamily === basics.osFamily);
		if (script === undefined) {
			notRun(runId, run, machine, 'skipped', 'The run has no command for its system.');
			return;
		}
		if (!isAgentConnected(machineId)) {
			notRun(runId, run, machine, 'offline', null);
			return;
		}
		const now = clock();
		const sent = runOnMachine(
			database,
			relay,
			secretsKey,
			{
				runId,
				machineId,
				user: { id: user.id, name: user.name },
				inUseName:
					run.origin.kind === 'person' ? user.name : `${user.name} (asked via ${run.origin.label})`,
				permissions: grants.map((grant) => grant.permission),
				shell: script.shell,
				command: script.command,
				timeoutMs: run.timeoutMs,
				ip: run.ip
			},
			now,
			{
				onOutput: () => {
					outputCame(runId, machineId);
				},
				onDone: (result) => {
					const ended = clock();
					finishMachine(database, runId, machineId, result, ended);
					// Saved: from here on, readers read the stored output.
					live.delete(liveKey(runId, machineId));
					auditMachineResult(
						database,
						{
							runId,
							userId: run.startedBy,
							machineId,
							machineName: name,
							status: result.status,
							reason: result.reason,
							exitCode: result.exitCode,
							durationMs: result.durationMs,
							outputBytes: result.outputBytes,
							outputSha256: result.outputSha256,
							sessionId: result.sessionId,
							observed: {
								kind: 'ran',
								errorsReported: result.errorsReported,
								wroteToStderr: result.wroteToStderr,
								wrapper: result.wrapper
							},
							via: viaOf(run)
						},
						ended
					);
					run.running -= 1;
					pump(runId);
				}
			}
		);
		switch (sent.kind) {
			case 'offline':
				notRun(runId, run, machine, 'offline', null);
				return;
			case 'sent':
				markRunning(database, runId, machineId, sent.sessionId, now);
				live.set(liveKey(runId, machineId), {
					startedAt: now,
					lastOutputAt: null,
					bytes: sent.live.bytes,
					read: sent.live.read
				});
				run.running += 1;
		}
	}

	function viaOf(run: ActiveRun): Record<string, string> {
		return run.origin.kind === 'assistant' ? run.origin.via : {};
	}

	/** Starts machines until 10 are running or none is waiting. */
	function pump(runId: string): void {
		const run = active.get(runId);
		if (run === undefined) {
			return;
		}
		while (run.running < COMMAND_LIMITS.maxRunning) {
			const next = waitingMachines(database, runId)[0];
			if (next === undefined) {
				break;
			}
			launch(runId, run, next);
		}
		endIfDone(runId, run);
		changed(runId);
	}

	return {
		/** Starts a run already in the database (its machines waiting). */
		begin(runId: string, ip: string): void {
			const row = findRun(database, runId);
			if (row === undefined) {
				throw new Error(`No command run ${runId} to begin`);
			}
			const grant = row.oauthGrantId === null ? undefined : findGrant(database, row.oauthGrantId);
			const origin: RunOrigin =
				row.requester === 'assistant' && row.oauthGrantId !== null
					? {
							kind: 'assistant',
							grantId: row.oauthGrantId,
							label: grant === undefined ? 'an AI assistant' : assistantLabel(grant.assistant),
							via: grant === undefined ? {} : viaDetail(grant.assistant, grant.clientId),
							unattended: row.preApproved
								? {
										kind: 'yes',
										savedCommandId: row.savedCommandId,
										savedCommandVersion: row.savedCommandVersion
									}
								: { kind: 'no' }
						}
					: { kind: 'person' };
			active.set(runId, {
				running: 0,
				startedBy: row.startedBy,
				// An approved assistant's run runs as its approver; a pre-approved one as the person.
				runAs:
					origin.kind === 'assistant' && !row.preApproved && row.decidedBy !== null
						? row.decidedBy
						: row.startedBy,
				origin,
				startedAt: row.startedAt.getTime(),
				timeoutMs: row.timeoutMs,
				scripts: scriptsOf(database, [runId]).map((script) => ({
					osFamily: script.osFamily,
					shell: script.shell,
					command: script.command
				})),
				ip
			});
			pump(runId);
		},

		/** After a cancel: a run with nothing running ends now. */
		settle(runId: string): void {
			pump(runId);
		},

		/** A run changed outside the runner (approved, denied, expired): its listeners hear it. */
		announce(runId: string): void {
			changed(runId);
		},

		/** Listens for changes to any run until the returned function is called. */
		onChange(listener: (runId: string) => void): () => void {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},

		/** Hears each output frame from any running machine until the returned function is called. */
		onOutput(listener: (runId: string, machineId: string) => void): () => void {
			outputListeners.add(listener);
			return () => {
				outputListeners.delete(listener);
			};
		},

		/** A machine's output so far while its command runs; undefined once its result is saved. */
		liveOutput(runId: string, machineId: string): LiveOutput | undefined {
			return live.get(liveKey(runId, machineId));
		},

		isActive(runId: string): boolean {
			return active.has(runId);
		}
	};
}

/**
 * The server's runner. Kept on globalThis like the relay: the dev server can load this module
 * more than once, and every copy must see the same runs.
 */
const RUNNER_KEY = Symbol.for('bmuster.command-runner');

export function commandRunner(deps: RunnerDeps): CommandRunner {
	const existing: unknown = Reflect.get(globalThis, RUNNER_KEY);
	if (isRunner(existing)) {
		return existing;
	}
	const created = createCommandRunner(deps);
	Reflect.set(globalThis, RUNNER_KEY, created);
	return created;
}

function isRunner(value: unknown): value is CommandRunner {
	return (
		typeof value === 'object' &&
		value !== null &&
		'begin' in value &&
		typeof value.begin === 'function' &&
		'onChange' in value &&
		typeof value.onChange === 'function'
	);
}

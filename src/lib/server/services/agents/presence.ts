import { announceChange } from '../live/changes.ts';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { reconnectingEvent, type MachineStatusEvent } from '#lib/domain/machines/machine-events.ts';
import type { MachineStatus } from '#lib/domain/machines/machine.ts';
import { machines } from '../../database/schema.ts';
import type { AppDatabase, Queryable } from '../../database/connection.ts';
import { recordAudit } from '../audit/audit.ts';
import { serverLog } from '../logs/server-log.ts';
import { raiseNotification } from '../notifications/events.ts';
import {
	agentConnected,
	agentDisconnected,
	disconnectAgent,
	isAgentConnected,
	type LivePeer
} from './live-agents.ts';

/**
 * Online, reconnecting and offline (SPEC-PRESENCE). There is one truth: a machine is online while
 * its agent's live socket is open, which is exactly while a session can start on it (P13). So no
 * page can say Online while another says the machine is offline. It is reconnecting from the moment
 * the socket closes, and offline once it has been gone for the grace period. A check-in never makes
 * a machine online. Only going offline and coming back are recorded in Activity and raised as
 * notification events, so a quick reconnect records nothing.
 *
 * Who is connected lives in memory (live-agents.ts), and only this file changes it. The database
 * keeps what a restart needs: whether the agent has ever used the socket, and since when it has
 * been offline.
 */

/** How long a socket may be gone (reconnecting) before its machine shows offline. */
export const PRESENCE_GRACE_MS = 60_000;

/**
 * After a restart nobody is connected yet. Agents wait up to 60 s between
 * reconnect attempts, so a machine that was online gets twice the grace.
 */
const RESTART_GRACE_MS = 2 * PRESENCE_GRACE_MS;

/** A machine whose socket closed a moment ago. */
type Grace = {
	/** When the socket closed (or, after a restart, when it was last seen). */
	disconnectedAt: number;
	/** When it goes offline unless it reconnects. */
	deadline: number;
	timer: ReturnType<typeof setTimeout>;
};

type StatusListener = (event: MachineStatusEvent) => void;

type PresenceState = {
	graces: Map<string, Grace>;
	listeners: Set<StatusListener>;
};

/** On globalThis, like live-agents.ts: the dev server can load this module more than once. */
const STATE_KEY = Symbol.for('bmuster.presence');

function presenceState(): PresenceState {
	const existing: unknown = Reflect.get(globalThis, STATE_KEY);
	if (isPresenceState(existing)) {
		return existing;
	}
	const created: PresenceState = { graces: new Map(), listeners: new Set() };
	Reflect.set(globalThis, STATE_KEY, created);
	return created;
}

function isPresenceState(value: unknown): value is PresenceState {
	return (
		typeof value === 'object' &&
		value !== null &&
		'graces' in value &&
		value.graces instanceof Map &&
		'listeners' in value &&
		value.listeners instanceof Set
	);
}

const { graces, listeners } = presenceState();

/** The columns presence reads from a machine row. */
const PRESENCE_COLUMNS = {
	id: machines.id,
	enrolledAt: machines.enrolledAt,
	lastSeenAt: machines.lastSeenAt,
	socketConnectedAt: machines.socketConnectedAt,
	socketOfflineSince: machines.socketOfflineSince
};

type PresenceRow = {
	id: string;
	enrolledAt: Date;
	lastSeenAt: Date;
	socketConnectedAt: Date | null;
	socketOfflineSince: Date | null;
};

/** Online, reconnecting or offline, and since when (SPEC-PRESENCE P1–P4, P9, P13). */
export function presenceOf(machine: PresenceRow, now: number): MachineStatus {
	if (isAgentConnected(machine.id)) {
		return { kind: 'online' };
	}
	const grace = graces.get(machine.id);
	if (grace !== undefined) {
		return goneSince(grace.disconnectedAt, now < grace.deadline);
	}
	if (machine.socketOfflineSince !== null) {
		return offlineSince(machine.socketOfflineSince.getTime());
	}
	// Its socket has never opened, or not in this process yet.
	const since = (
		machine.socketConnectedAt === null ? machine.enrolledAt : machine.lastSeenAt
	).getTime();
	return goneSince(since, now - since < PRESENCE_GRACE_MS);
}

function goneSince(at: number, reconnecting: boolean): MachineStatus {
	return reconnecting
		? { kind: 'reconnecting', sinceIso: new Date(at).toISOString() }
		: offlineSince(at);
}

/** Every one of these machines' status now: what a live feed starts with (P14). */
export function statusesOf(
	database: Queryable,
	machineIds: ReadonlySet<string>,
	now: number
): MachineStatusEvent[] {
	const atIso = new Date(now).toISOString();
	return database
		.select(PRESENCE_COLUMNS)
		.from(machines)
		.where(isNull(machines.removedAt))
		.all()
		.filter((row) => machineIds.has(row.id))
		.map((row) => ({ machineId: row.id, status: presenceOf(row, now), atIso }));
}

function offlineSince(at: number): MachineStatus {
	return { kind: 'offline', sinceIso: new Date(at).toISOString() };
}

/** A host name or address, with a port or not; anything else an agent sends is not kept. */
const HOST = /^[\w.:[\]-]{1,255}$/;

/**
 * The agent's live socket opened: online, and "came back online" if it had gone offline. `host`
 * is the address it asked for (SPEC-ADMIN-SAFETY part 9).
 */
export function socketOpened(
	database: AppDatabase,
	machineId: string,
	peer: LivePeer,
	host: string | null,
	now: number
): void {
	const wasConnected = isAgentConnected(machineId);
	clearTimeout(graces.get(machineId)?.timer);
	graces.delete(machineId);
	agentConnected(machineId, peer);
	const cameBack = database.transaction((tx) => {
		const row = tx
			.select({
				name: machines.name,
				hostname: machines.hostname,
				socketOfflineSince: machines.socketOfflineSince
			})
			.from(machines)
			.where(eq(machines.id, machineId))
			.get();
		if (row === undefined) {
			return false;
		}
		tx.update(machines)
			.set({
				socketConnectedAt: new Date(now),
				connectedHost: host !== null && HOST.test(host) ? host.toLowerCase() : null,
				socketOfflineSince: null,
				lastSeenAt: new Date(now)
			})
			.where(eq(machines.id, machineId))
			.run();
		if (row.socketOfflineSince === null) {
			return false;
		}
		recordAudit(
			tx,
			{
				actor: { kind: 'system' },
				kind: 'machine-online',
				target: row.name,
				machineId,
				detail: { offlineSince: row.socketOfflineSince.toISOString() }
			},
			now
		);
		raiseNotification(
			tx,
			{
				kind: 'machine-online',
				machineId,
				detail: {
					machineName: row.name,
					hostname: row.hostname,
					offlineSince: row.socketOfflineSince.toISOString()
				}
			},
			now
		);
		return true;
	});
	// A newer connection replacing an open one changes nothing anyone sees.
	if (cameBack || !wasConnected) {
		publish({ machineId, status: { kind: 'online' }, atIso: new Date(now).toISOString() });
	}
}

/**
 * An agent's live socket closed. False when a newer one from the same machine had replaced it,
 * which leaves the machine online.
 */
export function socketClosed(
	database: AppDatabase,
	machineId: string,
	peer: LivePeer,
	now: number
): boolean {
	const closed = agentDisconnected(machineId, peer);
	if (closed) {
		connectionLost(database, machineId, now);
	}
	return closed;
}

/** Closes an agent's socket from here: its machine was removed or left, or its key was replaced. */
export function endConnection(
	database: AppDatabase,
	machineId: string,
	code: number,
	reason: string,
	now: number
): void {
	if (disconnectAgent(machineId, code, reason)) {
		connectionLost(database, machineId, now);
	}
}

/** Reconnecting at once, offline when the grace runs out (P9). A removed machine is neither. */
function connectionLost(database: AppDatabase, machineId: string, now: number): void {
	const { changes } = database
		.update(machines)
		.set({ lastSeenAt: new Date(now) })
		.where(and(eq(machines.id, machineId), isNull(machines.removedAt)))
		.run();
	if (changes > 0) {
		startGrace(database, machineId, now, now + PRESENCE_GRACE_MS);
		publish(reconnectingEvent(machineId, now));
	}
}

/** One machine's status now (P13); undefined when there is no such machine. */
export function machineStatus(
	database: Queryable,
	machineId: string,
	now: number
): MachineStatus | undefined {
	const row = database
		.select(PRESENCE_COLUMNS)
		.from(machines)
		.where(eq(machines.id, machineId))
		.get();
	return row === undefined ? undefined : presenceOf(row, now);
}

/** Why a session cannot start on a machine that is not online, in its status's words (P9). */
export function unreachableMessage(database: Queryable, machineId: string, now: number): string {
	return machineStatus(database, machineId, now)?.kind === 'reconnecting'
		? 'This machine is reconnecting. Try again in a moment.'
		: 'This machine is offline.';
}

/**
 * A machine that has just enrolled shows Reconnecting until its first connection, and Offline when
 * none came: open pages hear when that time is up, as nothing is written then.
 */
export function awaitFirstConnection(): void {
	setTimeout(announceChange, PRESENCE_GRACE_MS + 1_000).unref();
}

/**
 * At start-up: a machine whose socket was open when the server stopped has
 * not reconnected yet. It stays online for the restart grace from its last
 * contact (or from now, if that is later), rather than everything going
 * offline at once.
 */
export function restorePresence(database: AppDatabase, now: number): void {
	const rows = database
		.select({ id: machines.id, lastSeenAt: machines.lastSeenAt })
		.from(machines)
		.where(
			and(
				isNull(machines.removedAt),
				isNotNull(machines.socketConnectedAt),
				isNull(machines.socketOfflineSince)
			)
		)
		.all();
	for (const row of rows) {
		if (!graces.has(row.id) && !isAgentConnected(row.id)) {
			const lastSeen = row.lastSeenAt.getTime();
			startGrace(database, row.id, lastSeen, Math.max(lastSeen, now) + RESTART_GRACE_MS);
		}
	}
}

/** How soon a write that failed is tried again. */
const GRACE_AGAIN_MS = 10_000;

function startGrace(
	database: AppDatabase,
	machineId: string,
	disconnectedAt: number,
	deadline: number
): void {
	clearTimeout(graces.get(machineId)?.timer);
	const timer = setTimeout(
		() => {
			try {
				graceEnded(database, machineId, disconnectedAt);
			} catch (caught) {
				// An error in a timer would end the whole server; the machine is still to be recorded.
				serverLog('error', 'agents', `Could not record a machine as offline: ${String(caught)}`);
				startGrace(database, machineId, disconnectedAt, Date.now() + GRACE_AGAIN_MS);
			}
		},
		Math.max(0, deadline - Date.now())
	);
	timer.unref();
	graces.set(machineId, { disconnectedAt, deadline, timer });
}

/** The socket stayed away for the whole grace: offline, recorded once, since it closed. */
function graceEnded(database: AppDatabase, machineId: string, disconnectedAt: number): void {
	if (graces.get(machineId)?.disconnectedAt !== disconnectedAt) {
		return;
	}
	graces.delete(machineId);
	const since = new Date(disconnectedAt);
	const wentOffline = database.transaction((tx) => {
		const row = tx
			.select({
				name: machines.name,
				hostname: machines.hostname,
				removedAt: machines.removedAt,
				socketOfflineSince: machines.socketOfflineSince
			})
			.from(machines)
			.where(eq(machines.id, machineId))
			.get();
		// A removed (or unknown) machine left on purpose; one already offline was recorded before.
		if (row?.removedAt !== null || row.socketOfflineSince !== null) {
			return false;
		}
		tx.update(machines).set({ socketOfflineSince: since }).where(eq(machines.id, machineId)).run();
		recordAudit(
			tx,
			{
				actor: { kind: 'system' },
				kind: 'machine-offline',
				target: row.name,
				machineId,
				detail: {}
			},
			disconnectedAt
		);
		raiseNotification(
			tx,
			{
				kind: 'machine-offline',
				machineId,
				detail: { machineName: row.name, hostname: row.hostname, offlineSince: since.toISOString() }
			},
			disconnectedAt
		);
		return true;
	});
	if (wentOffline) {
		publish({
			machineId,
			status: { kind: 'offline', sinceIso: since.toISOString() },
			atIso: new Date().toISOString()
		});
	}
}

/** Hears every status change, for the console's live feed. Returns the unsubscribe. */
export function onStatusChange(listener: StatusListener): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function publish(event: MachineStatusEvent): void {
	announceChange();
	for (const listener of listeners) {
		listener(event);
	}
}

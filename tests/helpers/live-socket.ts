import type { AppDatabase } from '#lib/server/database/connection.ts';
import type { LivePeer } from '#lib/server/services/agents/live-agents.ts';
import { socketClosed, socketOpened } from '#lib/server/services/agents/presence.ts';

/** Live sockets for tests that care when an agent is connected, not what it hears. */
const open = new Map<string, LivePeer>();

export function openSocket(
	database: AppDatabase,
	machineId: string,
	host: string | null,
	now: number
): void {
	const peer: LivePeer = { send: () => undefined, close: () => undefined };
	open.set(machineId, peer);
	socketOpened(database, machineId, peer, host, now);
}

export function closeSocket(database: AppDatabase, machineId: string, now: number): void {
	const peer = open.get(machineId);
	if (peer === undefined) {
		throw new Error(`No open socket for ${machineId}`);
	}
	open.delete(machineId);
	socketClosed(database, machineId, peer, now);
}

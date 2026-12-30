import type { SessionInUse } from '#lib/domain/sessions/session.ts';
import { OutputRing } from './output-ring.ts';
import { noSharedClipboard } from './relay-desktop.ts';
import type {
	ClipboardTransfer,
	EndedSession,
	LocalEnd,
	SessionRecord,
	SharedClipboard
} from './session-record.ts';

/**
 * One session as the relay (`relay.ts`) holds it while it runs: its two ends, what is counted
 * and kept for it, and how long it lasts without a browser.
 */

/** One end of a session: a socket, as the socket routes provide it. */
export type RelayPeer = {
	sendText: (text: string) => void;
	sendBytes: (data: Uint8Array, sent: () => void) => void;
	pause: () => void;
	resume: () => void;
	close: (code: number, reason: string) => void;
};

export type Side = {
	peer: RelayPeer | undefined;
	/** Bytes handed to this side's socket and not yet written. */
	waiting: number;
	/** This side's reading is paused because the other side is behind. */
	paused: boolean;
};

export type LiveSession = {
	record: SessionRecord;
	id: string;
	machineId: string;
	userId: string;
	local: LocalEnd | undefined;
	onEnded: (session: EndedSession) => void;
	onClipboard: (transfer: ClipboardTransfer) => void;
	agent: Side;
	browser: Side;
	ring: OutputRing;
	earlyInput: Uint8Array[];
	/**
	 * The browser's latest terminal size. A resize that arrives before the
	 * agent's socket is kept and goes to the agent when it attaches, so a
	 * phone turned while the shell starts still gets the wider grid.
	 */
	lastResize: { cols: number; rows: number } | undefined;
	bytesOut: number;
	bytesIn: number;
	sharedClipboard: SharedClipboard;
	lastInputAt: number;
	everAttached: boolean;
	timers: Map<'agent' | 'browser' | 'idle', ReturnType<typeof setTimeout>>;
	/** Sees what a terminal types and shows, and changes nothing (SPEC-RISKY-ACTIONS RA6). */
	watcher: SessionWatcher | undefined;
};

export type SessionWatcher = {
	typed: (data: Uint8Array) => void;
	shown: (data: Uint8Array) => void;
};

/** A session just asked for: neither end is connected yet. */
export function liveSession(
	record: SessionRecord,
	onEnded: (session: EndedSession) => void,
	onClipboard: (transfer: ClipboardTransfer) => void,
	local: LocalEnd | undefined,
	replayBytes: number
): LiveSession {
	return {
		record,
		id: record.id,
		machineId: record.machineId,
		userId: record.userId,
		local,
		onEnded,
		onClipboard,
		agent: { peer: undefined, waiting: 0, paused: false },
		browser: { peer: undefined, waiting: 0, paused: false },
		ring: new OutputRing(replayBytes),
		earlyInput: [],
		lastResize: undefined,
		bytesOut: 0,
		bytesIn: 0,
		sharedClipboard: noSharedClipboard(),
		lastInputAt: Date.now(),
		everAttached: false,
		timers: new Map(),
		watcher: undefined
	};
}

/**
 * How long the session lasts without a browser (SPEC-PHONE-SESSIONS A1), and the same in words.
 * Only a console user's desktop that has had one is held longer; a guest's, a terminal and a
 * session nobody joined are not.
 */
export function withoutBrowser(
	session: LiveSession,
	limits: { noBrowserMs: number; heldDesktopMs: number }
): { ms: number; text: string } {
	const { record, everAttached } = session;
	const held = record.kind === 'desktop' && record.viewer.kind === 'user' && everAttached;
	return held
		? { ms: limits.heldDesktopMs, text: `${String(limits.heldDesktopMs / 60_000)} minutes` }
		: { ms: limits.noBrowserMs, text: `${String(limits.noBrowserMs / 1000)} seconds` };
}

/** How "In use" on the machine names the session (T8). */
export function inUseOf(record: SessionRecord): SessionInUse {
	switch (record.kind) {
		case 'terminal':
		case 'files':
			return { kind: record.kind, userName: record.userName };
		case 'session-files':
			return { kind: 'files', userName: record.userName };
		case 'desktop':
			return { kind: 'desktop', mode: record.mode, userName: record.userName };
		case 'exec':
			return { kind: 'command', userName: record.userName, runId: record.runId };
	}
}

/** A text frame as JSON; undefined when it is not. */
export function parseJson(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
}

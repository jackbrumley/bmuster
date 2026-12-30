import {
	browserTicketReplySchema,
	openSessionReplySchema,
	serverControlSchema,
	type OpenSessionRequest
} from '#lib/schemas/sessions/sessions.ts';
import { apiRequest } from '#lib/utils/api-client.ts';
import { announceAgentLost, announceUnreachable } from './machine-presence.svelte.ts';

/**
 * One session's link to the server, as a page sees it (SPEC-SESSIONS T4,
 * T6; SPEC-DESKTOP R2): asks for a session, connects the browser's socket
 * with the ticket, and comes back to the same session after a reload or a
 * dropped connection (AGENTS.md §13). The session lives on the server; this
 * only watches it. Terminal and desktop pages build on it; what the frames
 * mean is theirs.
 *
 * Phones suspend a page that is not looked at, and its socket can die without
 * a word (SPEC-PHONE-SESSIONS A3). So when the page is visible again, comes
 * out of the back/forward cache or goes online, a waiting retry runs at once,
 * and a socket that looks open is asked with a ping: 3 seconds of silence and
 * it is replaced.
 */

export type Connection =
	| { kind: 'idle' }
	| { kind: 'starting' }
	| { kind: 'connecting' }
	/** `ready`: the machine's end is open, so input reaches it. */
	| { kind: 'live'; ready: boolean; sinceMs: number }
	| { kind: 'reconnecting' }
	/** Another window took the session over. */
	| { kind: 'moved' }
	| { kind: 'ended'; message: string };

/** What the page hears from the link. */
export type LinkEvents = {
	/** The socket is attached; `resumed` when coming back to a running session. */
	attached: (resumed: boolean) => void;
	/** The machine's end is open. */
	ready: () => void;
	binary: (data: Uint8Array) => void;
	/** A text frame that is not the server's own control message. */
	text: (text: string) => void;
	/** The session ended (also after a reload finds it gone). */
	ended: () => void;
};

/**
 * Where a session is asked for and reattached: the console's own endpoints, or a share
 * link's guest endpoints (SPEC-SHARE-LINKS). The socket is the same for both.
 */
export type SessionRoute = {
	/** POST here with the open request; the reply is the session and a browser ticket. */
	openUrl: string;
	/** What is posted: the console's open request as it is, or a guest's with who they are. */
	openBody: (request: OpenSessionRequest) => unknown;
	/** The request for a fresh browser ticket for this running session. */
	ticket: (sessionId: string) => { url: string; body: unknown };
	/** Where this tab remembers its running session (sessionStorage). */
	storageKey: string;
	/** How long the page keeps trying to come back: a little less than the server holds the session. */
	reconnectForMs: number;
};

/** The server holds a person's desktop for 15 minutes, everything else for 60 seconds (relay.ts). */
const HELD_RECONNECT_MS = 14 * 60_000;
export const BRIEF_RECONNECT_MS = 55_000;

/** The console's endpoints for a person's own sessions on a machine. */
export function consoleSessionRoute(
	kind: OpenSessionRequest['kind'],
	machineId: string
): SessionRoute {
	return {
		openUrl: `/api/machines/${machineId}/sessions`,
		openBody: (request) => request,
		ticket: (sessionId) => ({ url: `/api/sessions/${sessionId}/browser-ticket`, body: undefined }),
		storageKey: `bmuster.${kind}.${machineId}`,
		reconnectForMs: kind === 'desktop' ? HELD_RECONNECT_MS : BRIEF_RECONNECT_MS
	};
}

/** What is kept per tab: the session, when it started, and the page's own tag (shell or mode). */
export type SavedSession = { sessionId: string; sinceMs: number; tag: string };

/** Between two tries to come back; the first after a drop is immediate. */
const RETRY_EVERY_MS = 2000;

/** An open socket that says nothing for this long after a ping is dead. */
const PROBE_MS = 3000;

/** A request for a ticket is given up after this, so one stuck on a dead network holds up nothing. */
const TICKET_TIMEOUT_MS = 10_000;

/** The reply status for a request with no console session behind it. */
const SIGNED_OUT = 401;

/** The reply status when the machine is not connected (sessions.ts). */
const NOT_CONNECTED = 503;

/** Close codes from the server (relay.ts). */
const CLOSE_ENDED = 4000;
const CLOSE_REPLACED = 4001;

function readSaved(key: string): SavedSession | undefined {
	try {
		const text = sessionStorage.getItem(key);
		if (text === null) {
			return undefined;
		}
		const value: unknown = JSON.parse(text);
		if (
			typeof value === 'object' &&
			value !== null &&
			'sessionId' in value &&
			typeof value.sessionId === 'string' &&
			'tag' in value &&
			typeof value.tag === 'string' &&
			'sinceMs' in value &&
			typeof value.sinceMs === 'number'
		) {
			return { sessionId: value.sessionId, tag: value.tag, sinceMs: value.sinceMs };
		}
		return undefined;
	} catch {
		return undefined;
	}
}

function writeSaved(key: string, saved: SavedSession | undefined): void {
	try {
		if (saved === undefined) {
			sessionStorage.removeItem(key);
		} else {
			sessionStorage.setItem(key, JSON.stringify(saved));
		}
	} catch {
		// Private windows can refuse storage; the session then ends with the page.
	}
}

function socketUrl(sessionId: string, ticket: string): string {
	const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
	return `${scheme}//${window.location.host}/api/sessions/${sessionId}/socket?ticket=${encodeURIComponent(ticket)}`;
}

export class SessionLink {
	connection = $state<Connection>({ kind: 'idle' });

	readonly #machineId: string;
	readonly #route: SessionRoute;
	readonly #storageKey: string;
	readonly #events: LinkEvents;
	#socket: WebSocket | undefined;
	#sessionId: string | undefined;
	#sinceMs = 0;
	#reconnectUntil = 0;
	#retryTimer: ReturnType<typeof setTimeout> | undefined;
	#probeTimer: ReturnType<typeof setTimeout> | undefined;
	/** The reattach whose request is out; one that is no longer this one has been overtaken. */
	#reattaching: symbol | undefined;
	#listening = false;
	#detached = false;

	constructor(route: SessionRoute, machineId: string, events: LinkEvents) {
		this.#machineId = machineId;
		this.#route = route;
		this.#storageKey = route.storageKey;
		this.#events = events;
	}

	/** The running session, to hand to another window of this browser (SPEC-DESKTOP-POPOUT 7). */
	get handover(): SavedSession | undefined {
		return readSaved(this.#storageKey);
	}

	/**
	 * Takes on a session another window of this browser handed over: `resume`
	 * then joins it, and a reload of this window comes back to it. A window
	 * that already has a session of its own (a reload, after it started a
	 * new one) keeps that one.
	 */
	adopt(saved: SavedSession): void {
		if (readSaved(this.#storageKey) === undefined) {
			writeSaved(this.#storageKey, saved);
		}
	}

	/** Comes back to this tab's running session after a reload: its tag, or undefined when there is none. */
	async resume(): Promise<string | undefined> {
		const saved = readSaved(this.#storageKey);
		if (saved === undefined) {
			return undefined;
		}
		this.#sessionId = saved.sessionId;
		this.#sinceMs = saved.sinceMs;
		this.connection = { kind: 'connecting' };
		this.#listen();
		this.#startWindow();
		await this.#reattach();
		return saved.tag;
	}

	/** Asks for a new session; false when the server refused (the reason is in `connection`). */
	async start(request: OpenSessionRequest, tag: string): Promise<boolean> {
		this.#stopTrying();
		this.connection = { kind: 'starting' };
		const result = await apiRequest({
			method: 'POST',
			url: this.#route.openUrl,
			body: this.#route.openBody(request),
			reply: openSessionReplySchema
		});
		if (!result.ok) {
			this.connection = { kind: 'ended', message: result.message };
			if (result.status === NOT_CONNECTED) {
				announceUnreachable(this.#machineId);
			}
			return false;
		}
		this.#sessionId = result.data.sessionId;
		this.#sinceMs = Date.now();
		writeSaved(this.#storageKey, {
			sessionId: result.data.sessionId,
			tag,
			sinceMs: this.#sinceMs
		});
		// The page may have gone while the request was out; it can come back to the session.
		if (!this.#isDetached()) {
			this.#listen();
			this.#startWindow();
			this.#connect(result.data.sessionId, result.data.browserTicket);
		}
		return true;
	}

	/** True while the socket is open. */
	get open(): boolean {
		return this.#socket?.readyState === WebSocket.OPEN;
	}

	sendText(text: string): void {
		if (this.#socket?.readyState === WebSocket.OPEN) {
			this.#socket.send(text);
		}
	}

	sendBytes(data: Uint8Array<ArrayBuffer>): void {
		if (this.#socket?.readyState === WebSocket.OPEN) {
			this.#socket.send(data);
		}
	}

	/** Ends the session on the machine. */
	end(): void {
		this.sendText(JSON.stringify({ type: 'end' }));
	}

	/** Takes the session back from another window. */
	async takeBack(): Promise<void> {
		this.connection = { kind: 'connecting' };
		this.#startWindow();
		await this.#reattach();
	}

	/** The page is going away: let go of the socket, not the session (it can come back). */
	detach(): void {
		this.#detached = true;
		document.removeEventListener('visibilitychange', this.#onVisibility);
		window.removeEventListener('pageshow', this.#onPageShow);
		window.removeEventListener('online', this.#wake);
		this.#stopTrying();
	}

	/** Browser only, so from the first session on, not the constructor (which also runs on the server). */
	#listen(): void {
		if (this.#listening) {
			return;
		}
		this.#listening = true;
		document.addEventListener('visibilitychange', this.#onVisibility);
		window.addEventListener('pageshow', this.#onPageShow);
		window.addEventListener('online', this.#wake);
	}

	readonly #onVisibility = (): void => {
		if (document.visibilityState === 'visible') {
			this.#wake();
		}
	};

	readonly #onPageShow = (event: PageTransitionEvent): void => {
		if (event.persisted) {
			this.#wake();
		}
	};

	/** The page or the network is back: retry now, or find out whether the socket still lives. */
	readonly #wake = (): void => {
		switch (this.connection.kind) {
			case 'idle':
			case 'starting':
			case 'moved':
			case 'ended':
				return;
			case 'connecting':
			case 'live':
			case 'reconnecting':
				break;
		}
		const socket = this.#socket;
		if (socket === undefined) {
			void this.#reattach();
		} else if (socket.readyState === WebSocket.OPEN) {
			this.#probe(socket);
		} else if (socket.readyState > WebSocket.OPEN) {
			// Closed while the page was suspended; its close event may still be to come.
			this.#replaceSocket();
		}
	};

	#probe(socket: WebSocket): void {
		if (this.#probeTimer !== undefined) {
			return;
		}
		socket.send(JSON.stringify({ type: 'ping' }));
		this.#probeTimer = setTimeout(() => {
			this.#replaceSocket();
		}, PROBE_MS);
	}

	#stopProbe(): void {
		clearTimeout(this.#probeTimer);
		this.#probeTimer = undefined;
	}

	/** The connection is lost: come back at once. */
	#replaceSocket(): void {
		this.#closeSocket();
		if (this.connection.kind === 'live') {
			this.#startWindow();
		}
		this.connection = { kind: 'reconnecting' };
		void this.#reattach();
	}

	/** Coming back is tried from now until just before the server gives the session up. */
	#startWindow(): void {
		this.#reconnectUntil = Date.now() + this.#route.reconnectForMs;
	}

	/** Lets go of the socket, a waiting retry and a request that is out. */
	#stopTrying(): void {
		clearTimeout(this.#retryTimer);
		this.#reattaching = undefined;
		this.#closeSocket();
	}

	#isDetached(): boolean {
		return this.#detached;
	}

	#isCurrent(attempt: symbol): boolean {
		return this.#reattaching === attempt;
	}

	#closeSocket(): void {
		this.#stopProbe();
		const socket = this.#socket;
		this.#socket = undefined;
		socket?.close(1000, 'Leaving');
	}

	#ended(message: string): void {
		this.#stopTrying();
		writeSaved(this.#storageKey, undefined);
		this.connection = { kind: 'ended', message };
		this.#events.ended();
	}

	/** Asks for a ticket and connects with it; does nothing while an earlier one is still asking. */
	async #reattach(): Promise<void> {
		const sessionId = this.#sessionId;
		if (sessionId === undefined || this.#detached || this.#reattaching !== undefined) {
			return;
		}
		clearTimeout(this.#retryTimer);
		const attempt = Symbol('reattach');
		this.#reattaching = attempt;
		const ticket = this.#route.ticket(sessionId);
		const result = await apiRequest({
			method: 'POST',
			url: ticket.url,
			body: ticket.body,
			reply: browserTicketReplySchema,
			signal: AbortSignal.timeout(TICKET_TIMEOUT_MS)
		});
		// The page may have gone, or started another session, while the request was out.
		if (!this.#isCurrent(attempt)) {
			return;
		}
		this.#reattaching = undefined;
		if (!result.ok) {
			if (result.status === SIGNED_OUT) {
				// The server ends the sessions of someone signed out (SPEC-PHONE-SESSIONS part C).
				this.#ended(result.message);
				return;
			}
			// The server could not be reached: try again while the session can still be there.
			this.#retryLater();
			return;
		}
		switch (result.data.kind) {
			case 'issued':
				this.#connect(sessionId, result.data.browserTicket);
				return;
			case 'ended':
				this.#ended(result.data.message);
		}
	}

	#retryLater(): void {
		if (Date.now() >= this.#reconnectUntil) {
			this.#ended('Lost the connection to the server.');
			return;
		}
		this.connection = { kind: 'reconnecting' };
		clearTimeout(this.#retryTimer);
		this.#retryTimer = setTimeout(() => {
			void this.#reattach();
		}, RETRY_EVERY_MS);
	}

	#connect(sessionId: string, ticket: string): void {
		this.#closeSocket();
		if (this.connection.kind !== 'reconnecting') {
			this.connection = { kind: 'connecting' };
		}
		const socket = new WebSocket(socketUrl(sessionId, ticket));
		socket.binaryType = 'arraybuffer';
		this.#socket = socket;
		socket.addEventListener('message', (event: MessageEvent<unknown>) => {
			if (this.#socket !== socket) {
				return;
			}
			// Any frame at all proves the connection.
			this.#stopProbe();
			if (event.data instanceof ArrayBuffer) {
				this.#events.binary(new Uint8Array(event.data));
				return;
			}
			if (typeof event.data === 'string') {
				this.#onText(event.data);
			}
		});
		socket.addEventListener('close', (event) => {
			if (this.#socket !== socket) {
				return;
			}
			this.#stopProbe();
			this.#socket = undefined;
			if (this.#detached || this.connection.kind === 'ended') {
				return;
			}
			if (event.code === CLOSE_REPLACED) {
				this.connection = { kind: 'moved' };
				return;
			}
			if (event.code === CLOSE_ENDED) {
				this.#ended('The session has ended.');
				return;
			}
			if (this.connection.kind === 'live') {
				this.#replaceSocket();
				return;
			}
			// It never attached: wait, or a server that refuses it would be asked without a pause.
			this.#retryLater();
		});
	}

	#onText(text: string): void {
		let json: unknown;
		try {
			json = JSON.parse(text);
		} catch {
			return;
		}
		const parsed = serverControlSchema.safeParse(json);
		if (!parsed.success) {
			this.#events.text(text);
			return;
		}
		switch (parsed.data.type) {
			case 'attached':
				this.connection = { kind: 'live', ready: false, sinceMs: this.#sinceMs };
				this.#events.attached(parsed.data.resumed);
				return;
			case 'ready':
				this.connection = { kind: 'live', ready: true, sinceMs: this.#sinceMs };
				this.#events.ready();
				return;
			case 'pong':
				return;
			case 'ended':
				// The machine's socket went with it: the page's status says so at once (SPEC-PRESENCE P11).
				if (parsed.data.reason === 'agent-lost') {
					announceAgentLost(this.#machineId);
				}
				this.#ended(parsed.data.message);
		}
	}
}

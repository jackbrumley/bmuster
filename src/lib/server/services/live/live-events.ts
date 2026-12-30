import type { LiveEvent } from '#lib/domain/commands/assistant-runs.ts';
import { LIVE_EVENT } from '#lib/schemas/commands/approvals.ts';
import type { Queryable } from '../../database/connection.ts';
import { authenticateSession } from '../auth/current-user.ts';
import { serverLog } from '../logs/server-log.ts';

/**
 * The console's live channel (`GET /api/live`, SPEC-LIVE): one stream per open console tab, as
 * server-sent events. It says only that something changed; each page then loads its data again as
 * the person looking at it. The session is checked again on every event.
 */
type Listener = () => void;

const CHANGED: LiveEvent = { kind: 'changed' };

/** Kept on globalThis like the runner: the dev server can load this module more than once. */
const LISTENERS_KEY = Symbol.for('bmuster.live-listeners');

function isListeners(value: unknown): value is Set<Listener> {
	return value instanceof Set;
}

function listeners(): Set<Listener> {
	const existing: unknown = Reflect.get(globalThis, LISTENERS_KEY);
	if (isListeners(existing)) {
		return existing;
	}
	const created = new Set<Listener>();
	Reflect.set(globalThis, LISTENERS_KEY, created);
	return created;
}

/** Tells every open console that something changed. One that fails does not keep it from the rest. */
export function publishLive(): void {
	for (const listener of [...listeners()]) {
		try {
			listener();
		} catch (caught) {
			serverLog('error', 'server', `Could not tell a console of a change: ${String(caught)}`);
		}
	}
}

/** Listens until the returned function is called. */
function onLive(listener: Listener): () => void {
	const all = listeners();
	all.add(listener);
	return () => {
		all.delete(listener);
	};
}

const KEEP_ALIVE_MS = 25_000;
const RETRY_MS = 5_000;

/** One console tab's stream, for the person whose session cookie is `token`. */
export function liveStream(
	database: Queryable,
	token: string,
	clock: () => number
): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	let stop = (): void => undefined;
	return new ReadableStream<Uint8Array>({
		start(controller) {
			let open = true;
			const write = (text: string): void => {
				if (open) {
					controller.enqueue(encoder.encode(text));
				}
			};
			const changed = `event: ${LIVE_EVENT}\ndata: ${JSON.stringify(CHANGED)}\n\n`;
			const unsubscribe = onLive(() => {
				if (authenticateSession(database, token, clock()) === undefined) {
					stop();
					controller.close();
					return;
				}
				write(changed);
			});
			const keepAlive = setInterval(() => {
				write(': keep-alive\n\n');
			}, KEEP_ALIVE_MS);
			keepAlive.unref();
			stop = () => {
				open = false;
				unsubscribe();
				clearInterval(keepAlive);
			};
			// What changed between the page's load and now would be missed: it starts by loading again.
			write(`retry: ${String(RETRY_MS)}\n\n${changed}`);
		},
		cancel() {
			stop();
		}
	});
}

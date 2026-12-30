import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { rawVisit } from '../http/request-gate.ts';
import { addressWatch } from '../services/limits/refusals.ts';
import { serverLog } from '../services/logs/server-log.ts';
import { isSocketRefusal, matchSocketPath, type SocketRoute } from './socket-route.ts';

/** Every connection is pinged this often; one that misses a pong is dropped. */
const PING_MS = 30_000;

/** How long a refused client has to read why before the connection is cut. */
const REFUSED_CLOSE_MS = 5_000;

/** The largest message any socket accepts (a big paste into a terminal fits). */
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

/**
 * Attaches socket routes to a Node HTTP server. `routes` is read on every
 * upgrade so the dev server can hand over freshly reloaded modules.
 * Production refuses unknown paths; the dev server leaves them to Vite.
 */
/** Anything that emits Node's `upgrade` event: http.Server, Vite's dev server. */
export type UpgradeSource = {
	on: (
		event: 'upgrade',
		listener: (incoming: IncomingMessage, stream: Duplex, head: Buffer) => void
	) => unknown;
};

export function attachSocketRoutes(
	server: UpgradeSource,
	routes: () => Promise<readonly SocketRoute[]>,
	unmatched: 'refuse' | 'ignore'
): void {
	const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
	const alive = new WeakMap<WebSocket, boolean>();

	const pinger = setInterval(() => {
		for (const socket of sockets.clients) {
			if (alive.get(socket) === false) {
				socket.terminate();
				continue;
			}
			alive.set(socket, false);
			socket.ping();
		}
	}, PING_MS);
	pinger.unref();

	server.on('upgrade', (incoming: IncomingMessage, stream: Duplex, head: Buffer) => {
		// Node stops listening for errors once it hands the stream over, and an error nobody hears
		// ends the whole server: a client that hangs up now must cost only its own connection.
		stream.on('error', () => {
			stream.destroy();
		});
		// Vite's own socket, on the dev server only: anyone can send this header to a real one.
		if (
			unmatched === 'ignore' &&
			incoming.headers['sec-websocket-protocol']?.includes('vite-hmr') === true
		) {
			return;
		}
		// Sockets do not pass the first look at a request (request-gate.ts), so a block is asked here.
		if (unmatched === 'refuse' && addressWatch()?.turnsAway(rawVisit(incoming)) === true) {
			reject(stream, 403, { reason: 'forbidden', message: 'Forbidden' });
			return;
		}
		upgrade(incoming, stream, head).catch((error: unknown) => {
			serverLog('error', 'relay', `Socket upgrade failed: ${String(error)}`);
			reject(stream, 500, { reason: 'server-error', message: 'Internal Server Error' });
		});
	});

	async function upgrade(incoming: IncomingMessage, stream: Duplex, head: Buffer): Promise<void> {
		const request = toRequest(incoming);
		const pathname = new URL(request.url).pathname;
		const matched = (await routes())
			.map((route) => ({ route, params: matchSocketPath(route.path, pathname) }))
			.find((candidate) => candidate.params !== undefined);
		if (matched?.params === undefined) {
			if (unmatched === 'refuse') {
				addressWatch()?.rawRefused(rawVisit(incoming), 'unknown-address');
				reject(stream, 404, { reason: 'not-found', message: 'Not Found' });
			}
			return;
		}
		let socket: WebSocket | undefined;
		const session = await matched.route.accept(request, matched.params, {
			send: (data) => socket?.send(data),
			sendBinary: (data, sent) => {
				if (socket === undefined) {
					sent();
					return;
				}
				// The callback runs once the bytes are written (or the socket failed).
				socket.send(data, { binary: true }, () => {
					sent();
				});
			},
			pause: () => socket?.pause(),
			resume: () => socket?.resume(),
			close: (code, reason) => socket?.close(code, reason)
		});
		if (isSocketRefusal(session)) {
			reject(stream, session.status, { reason: session.reason, message: session.message });
			return;
		}
		sockets.handleUpgrade(incoming, stream, head, (accepted) => {
			socket = accepted;
			alive.set(accepted, true);
			let failed = false;
			/** One connection's trouble ends that connection, never the server. */
			const contained = (work: () => void): void => {
				try {
					work();
				} catch (error) {
					failed = true;
					serverLog('error', 'relay', `A socket was closed after an error: ${String(error)}`);
					accepted.close(1011, 'Server error');
				}
			};
			accepted.on('pong', () => {
				alive.set(accepted, true);
			});
			accepted.on('message', (data, isBinary) => {
				if (failed) {
					return;
				}
				contained(() => {
					if (isBinary) {
						session.binary(bytesOf(data));
					} else {
						session.message(bytesOf(data).toString('utf8'));
					}
				});
			});
			accepted.on('close', () => {
				contained(() => {
					session.close();
				});
			});
			accepted.on('error', () => {
				accepted.terminate();
			});
			contained(() => {
				session.open();
			});
		});
	}
}

/** The upgrade request as a WHATWG Request (headers only). */
function toRequest(incoming: IncomingMessage): Request {
	const headers = new Headers();
	for (const [name, value] of Object.entries(incoming.headers)) {
		if (value !== undefined) {
			headers.set(name, Array.isArray(value) ? value.join(', ') : value);
		}
	}
	return new Request(
		new URL(incoming.url ?? '/', `http://${incoming.headers.host ?? 'localhost'}`),
		{
			headers
		}
	);
}

function reject(stream: Duplex, status: number, body: { reason: string; message: string }): void {
	if (!stream.destroyed) {
		const json = JSON.stringify(body);
		stream.end(
			`HTTP/1.1 ${status} Refused\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`
		);
		// A client that never hangs up does not keep the connection.
		setTimeout(() => {
			stream.destroy();
		}, REFUSED_CLOSE_MS).unref();
	}
}

function bytesOf(data: Buffer | ArrayBuffer | Buffer[]): Buffer {
	if (Array.isArray(data)) {
		return Buffer.concat(data);
	}
	return Buffer.isBuffer(data) ? data : Buffer.from(data);
}

import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { connect as connectTcp, isIP, type Socket } from 'node:net';
import { connect as connectTls } from 'node:tls';
import type { LogTransport } from '#lib/domain/security/log-forwarding.ts';

/**
 * One connection to a log server (SPEC-SECURITY-TAB 7): **security work**. Over TLS the
 * certificate and the host name are always checked, and there is no way to ask for less. Nothing
 * here throws or rejects: every failure is a reason in plain words.
 */
export type LogServer = {
	host: string;
	port: number;
	transport: LogTransport;
	/** PEM of the only authority to trust for TLS; null for the public ones. */
	caPem: string | null;
};

export type SyslogTimeouts = {
	/** Finding the address, connecting and the TLS handshake together. */
	connectMs: number;
	writeMs: number;
	/**
	 * How long a new connection must stay open before anything is sent. A log server that wants a
	 * client certificate, or a proxy with nothing behind it, accepts first and hangs up a moment
	 * later; what was written in between would be lost.
	 */
	settleMs: number;
};

export const SYSLOG_TIMEOUTS: SyslogTimeouts = {
	connectMs: 10_000,
	writeMs: 10_000,
	settleMs: 300
};

type Handed = { kind: 'done' } | { kind: 'failed'; error: string };

export type SyslogConnection = {
	/** Hands framed messages to the operating system, in order. Failed: some may have gone. */
	send: (messages: readonly string[]) => Promise<Handed>;
	/** Waits, and fails if the connection broke by then. */
	stillOpenAfter: (ms: number) => Promise<Handed>;
	isOpen: () => boolean;
	close: () => void;
};

export type OpenedSyslog =
	{ kind: 'open'; connection: SyslogConnection } | { kind: 'failed'; error: string };

const DONE: Handed = { kind: 'done' };

const KEEP_ALIVE_MS = 30_000;

export function openSyslog(server: LogServer, timeouts: SyslogTimeouts): Promise<OpenedSyslog> {
	switch (server.transport) {
		case 'tls':
		case 'tcp':
			return openStream(server, timeouts);
		case 'udp':
			return openDatagrams(server, timeouts);
	}
}

function streamTo(server: LogServer): Socket {
	const { host, port } = server;
	if (server.transport === 'tcp') {
		return connectTcp({ host, port });
	}
	return connectTls({
		host,
		port,
		// Said outright, because NODE_TLS_REJECT_UNAUTHORIZED in the environment changes the default.
		rejectUnauthorized: true,
		minVersion: 'TLSv1.2',
		// Server name indication is for names only (RFC 6066); an address is checked as `host`.
		...(isIP(host) === 0 ? { servername: host } : {}),
		...(server.caPem === null ? {} : { ca: server.caPem })
	});
}

async function openStream(server: LogServer, timeouts: SyslogTimeouts): Promise<OpenedSyslog> {
	let socket: Socket;
	try {
		socket = streamTo(server);
	} catch (error) {
		// A pasted authority OpenSSL cannot read throws at once.
		return { kind: 'failed', error: reasonFor(server, error) };
	}
	const line = lineOf(server);
	socket.on('error', line.fail);
	const hungUp = (): void => {
		line.fail(new Error('closed'));
	};
	socket.on('end', hungUp);
	socket.on('close', hungUp);
	// Nothing is expected back, but unread bytes would hide that the other end hung up.
	socket.resume();
	socket.setKeepAlive(true, KEEP_ALIVE_MS);
	const connected = await line.within(timeouts.connectMs, 'connecting', (done) => {
		socket.once(server.transport === 'tls' ? 'secureConnect' : 'connect', done);
	});
	const settled = connected.kind === 'failed' ? connected : await line.quietFor(timeouts.settleMs);
	if (settled.kind === 'failed') {
		socket.destroy();
		return settled;
	}
	// An idle log connection must not keep a stopping server alive.
	socket.unref();
	return {
		kind: 'open',
		connection: {
			send: async (messages) => {
				const sent = await line.within(timeouts.writeMs, 'sending', (done) => {
					socket.write(messages.join(''), 'ascii', (error) => {
						if (error === undefined || error === null) {
							done();
						} else {
							line.fail(error);
						}
					});
				});
				if (sent.kind === 'failed') {
					socket.destroy();
				}
				return sent;
			},
			stillOpenAfter: line.quietFor,
			isOpen: line.isWhole,
			close: () => {
				// What is written still goes out; a log server that never hangs up is not waited for.
				socket.end();
				socket.setTimeout(timeouts.writeMs, () => {
					socket.destroy();
				});
			}
		}
	};
}

async function openDatagrams(server: LogServer, timeouts: SyslogTimeouts): Promise<OpenedSyslog> {
	const line = lineOf(server);
	let found: { address: string; family: number } | undefined;
	const looked = await line.within(timeouts.connectMs, 'connecting', (done) => {
		lookup(server.host).then((result) => {
			found = result;
			done();
		}, line.fail);
	});
	if (looked.kind === 'failed' || found === undefined) {
		return looked.kind === 'failed'
			? looked
			: { kind: 'failed', error: `${server.host} has no address.` };
	}
	const { address, family } = found;
	const socket = createSocket(family === 6 ? 'udp6' : 'udp4');
	socket.unref();
	socket.on('error', line.fail);
	let closed = false;
	const close = (): void => {
		if (!closed) {
			closed = true;
			socket.close();
		}
	};
	// Connected, so that a computer answering "nobody listens here" is heard.
	const connected = await line.within(timeouts.connectMs, 'connecting', (done) => {
		socket.once('connect', done);
		socket.connect(server.port, address);
	});
	if (connected.kind === 'failed') {
		close();
		return connected;
	}
	return {
		kind: 'open',
		connection: {
			send: async (messages) => {
				for (const message of messages) {
					const sent = await line.within(timeouts.writeMs, 'sending', (done) => {
						socket.send(message, (error) => {
							if (error === null) {
								done();
							} else {
								line.fail(error);
							}
						});
					});
					if (sent.kind === 'failed') {
						return sent;
					}
				}
				return DONE;
			},
			stillOpenAfter: line.quietFor,
			isOpen: () => !closed && line.isWhole(),
			close
		}
	};
}

type Line = {
	/** The connection broke, for this reason; the first one counts. */
	fail: (error: unknown) => void;
	isWhole: () => boolean;
	/** Runs a step until it calls `done`, the connection breaks, or the time is up. */
	within: (
		ms: number,
		doing: 'connecting' | 'sending',
		step: (done: () => void) => void
	) => Promise<Handed>;
	/** Done when nothing broke for this long. */
	quietFor: (ms: number) => Promise<Handed>;
};

/** What a connection's events say, for whoever waits on it now or asks later. */
function lineOf(server: LogServer): Line {
	let broken: { kind: 'failed'; error: string } | undefined;
	let waiting: ((outcome: Handed) => void) | undefined;
	const wait = (ms: number, atTheEnd: Handed, step: (done: () => void) => void): Promise<Handed> =>
		new Promise((resolve) => {
			if (broken !== undefined) {
				resolve(broken);
				return;
			}
			const settle = (outcome: Handed): void => {
				clearTimeout(timer);
				if (waiting === settle) {
					waiting = undefined;
				}
				resolve(outcome);
			};
			const timer = setTimeout(() => {
				if (atTheEnd.kind === 'failed') {
					broken ??= atTheEnd;
				}
				settle(atTheEnd);
			}, ms);
			waiting = settle;
			step(() => {
				settle(DONE);
			});
		});
	return {
		fail: (error) => {
			broken ??= { kind: 'failed', error: reasonFor(server, error) };
			waiting?.(broken);
		},
		isWhole: () => broken === undefined,
		within: (ms, doing, step) =>
			wait(
				ms,
				{
					kind: 'failed',
					error:
						doing === 'connecting'
							? `${placeOf(server)} did not answer within ${ms / 1000} seconds. Check the address, the port and any firewall in between.`
							: `${placeOf(server)} stopped taking messages for ${ms / 1000} seconds.`
				},
				step
			),
		quietFor: (ms) => wait(ms, DONE, () => undefined)
	};
}

const placeOf = ({ host, port }: LogServer): string => `${host} port ${port}`;

function codeOf(error: unknown): string {
	return error instanceof Error && 'code' in error && typeof error.code === 'string'
		? error.code
		: '';
}

/** Why it failed, in words an admin can act on, with the real reason kept. */
function reasonFor(server: LogServer, error: unknown): string {
	const place = placeOf(server);
	const code = codeOf(error);
	const raw = error instanceof Error ? error.message : String(error);
	switch (code) {
		case 'ENOTFOUND':
		case 'EAI_AGAIN':
			return `No address was found for ${server.host}. Check the name and this server’s DNS (${code}).`;
		case 'ECONNREFUSED':
			return `${place} refused the connection: nothing listens there, or a firewall says no (${code}).`;
		case 'EHOSTUNREACH':
		case 'ENETUNREACH':
		case 'ETIMEDOUT':
			return `${place} cannot be reached from this server (${code}).`;
		case 'ECONNRESET':
		case 'EPIPE':
			return `${place} hung up (${code}).${server.transport === 'tls' ? ' It may not use TLS on this port, or it may want a client certificate, which BMuster does not send.' : ''}`;
		case 'DEPTH_ZERO_SELF_SIGNED_CERT':
		case 'SELF_SIGNED_CERT_IN_CHAIN':
		case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
		case 'UNABLE_TO_GET_ISSUER_CERT':
		case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY':
			return `The certificate of ${place} is not from ${server.caPem === null ? 'a public authority. If it is your own, paste its authority’s certificate' : 'the authority you pasted'} (${code}). Nothing was sent.`;
		case 'ERR_TLS_CERT_ALTNAME_INVALID':
			return `The certificate of ${place} is for another name, not ${server.host} (${code}). Nothing was sent.`;
		case 'CERT_HAS_EXPIRED':
		case 'CERT_NOT_YET_VALID':
			return `The certificate of ${place} is out of date, or a clock is wrong (${code}). Nothing was sent.`;
		default:
			break;
	}
	if (raw === 'closed') {
		return `${place} closed the connection.`;
	}
	if (code === 'EPROTO' || code.startsWith('ERR_SSL_')) {
		return `${place} did not accept a TLS connection. It may not use TLS on this port, or it may want a client certificate (${code}).`;
	}
	return `Sending to ${place} failed: ${raw}`;
}

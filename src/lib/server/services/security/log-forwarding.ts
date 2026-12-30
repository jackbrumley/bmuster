import { X509Certificate } from 'node:crypto';
import { hostname } from 'node:os';
import { and, eq } from 'drizzle-orm';
import {
	LOG_FORWARDING_LABEL,
	USUAL_LOG_PORT,
	type LogForwardingView
} from '#lib/domain/security/log-forwarding.ts';
import { framedMessage, type SyslogEntry, type SyslogSource } from '#lib/domain/security/syslog.ts';
import type {
	LogForwardingRequest,
	LogForwardingTestResult
} from '#lib/schemas/security/log-forwarding.ts';
import type { AppDatabase, Queryable } from '../../database/connection.ts';
import { logForwarding } from '../../database/schema.ts';
import { auditAfter, newestAuditPosition, type AuditPlaced } from '../audit/audit-order.ts';
import { recordAudit } from '../audit/audit.ts';
import { serverLog } from '../logs/server-log.ts';
import { alertAdmins, type ChangedBy } from '../notifications/security-alerts.ts';
import { userNames } from '../users/users.ts';
import {
	openSyslog,
	SYSLOG_TIMEOUTS,
	type LogServer,
	type SyslogConnection,
	type SyslogTimeouts
} from './syslog-connection.ts';

/**
 * Forwards Activity to a log server as syslog (SPEC-SECURITY-TAB 7): **security work**. One row
 * holds the settings and the place in the audit log. The place moves only once the operating
 * system has taken the entries, so while the log server is away they wait and none is skipped.
 * Entries on their way when a connection breaks can be lost, or sent twice: syslog has no
 * receipts. Each has its id, so a log server can tell a repeat.
 */
const ROW = 1;
const POLL_MS = 2_000;
const BATCH = 100;
/** At most this many batches in a row, so a long wait's entries never hold up the server. */
const BATCHES_A_RUN = 50;
const FIRST_RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 5 * 60_000;

type Row = typeof logForwarding.$inferSelect;

function readRow(database: Queryable): Row | undefined {
	return database.select().from(logForwarding).where(eq(logForwarding.id, ROW)).get();
}

function viewOf(row: Row | undefined): LogForwardingView {
	if (row === undefined) {
		return {
			enabled: false,
			host: '',
			port: USUAL_LOG_PORT.tls,
			transport: 'tls',
			caPem: null,
			lastSentAtIso: null,
			lastError: null
		};
	}
	const { enabled, host, port, transport, caPem, lastSentAt, lastError } = row;
	const lastSentAtIso = lastSentAt?.toISOString() ?? null;
	return { enabled, host, port, transport, caPem, lastSentAtIso, lastError };
}

export function logForwardingView(database: Queryable): LogForwardingView {
	return viewOf(readRow(database));
}

const sameServer = (a: LogServer, b: LogServer): boolean =>
	a.host === b.host && a.port === b.port && a.transport === b.transport && a.caPem === b.caPem;

/** The settings in one line for the audit log. */
function settingsText({ enabled, ...server }: LogServer & { enabled: boolean }): string {
	const state = enabled ? 'on' : 'off';
	if (server.host === '') {
		return state;
	}
	const authority =
		server.transport !== 'tls'
			? ''
			: server.caPem === null
				? ', public authorities'
				: `, own authority ${authorityPrints(server.caPem).join(' ')}`;
	return `${state}, ${server.transport.toUpperCase()} to ${server.host} port ${server.port}${authority}`;
}

/** The SHA-256 fingerprint of each certificate; throws when one cannot be read. */
function authorityPrints(caPem: string): string[] {
	return caPem
		.split(/(?<=-----END CERTIFICATE-----)/)
		.filter((part) => part.trim() !== '')
		.map((part) => new X509Certificate(part).fingerprint256);
}

export type LogForwardingSaved =
	| { kind: 'saved'; forwarding: LogForwardingView }
	| { kind: 'refused'; status: 400; message: string };

/**
 * Saves the settings for an admin, audits the change and alerts every admin (ST15). The first time
 * it is turned on it starts from now, so years of Activity are not sent; this change is the first
 * entry. Turned off and on again it goes on from its place, so nobody can hide what they did by
 * turning it off for a while.
 */
export function saveLogForwarding(
	database: AppDatabase,
	by: ChangedBy,
	input: LogForwardingRequest,
	now: number
): LogForwardingSaved {
	if (input.caPem !== null) {
		try {
			authorityPrints(input.caPem);
		} catch {
			return {
				kind: 'refused',
				status: 400,
				message: 'That certificate cannot be read. Paste it again, with every line.'
			};
		}
	}
	return database.transaction((transaction): LogForwardingSaved => {
		const row = readRow(transaction);
		const before = viewOf(row);
		if (before.enabled === input.enabled && sameServer(before, input)) {
			return { kind: 'saved', forwarding: before };
		}
		const place = row?.position ?? 0;
		const settings = {
			...input,
			// 0 until it is first turned on.
			position:
				input.enabled && !before.enabled && place === 0 ? newestAuditPosition(transaction) : place,
			// How the last try went says nothing about another log server.
			...(sameServer(before, input) ? {} : { lastSentAt: null, lastError: null })
		};
		transaction
			.insert(logForwarding)
			.values({ id: ROW, ...settings })
			.onConflictDoUpdate({ target: logForwarding.id, set: settings })
			.run();
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: by.userId },
				kind: 'setting-changed',
				target: LOG_FORWARDING_LABEL,
				machineId: null,
				detail: { from: settingsText(before), to: settingsText(input) }
			},
			now
		);
		alertAdmins(
			transaction,
			{ kind: 'settings-changed', settings: [LOG_FORWARDING_LABEL] },
			{ kind: 'user', ...by },
			now
		);
		return { kind: 'saved', forwarding: logForwardingView(transaction) };
	});
}

const source = (): SyslogSource => ({ hostname: hostname(), processId: String(process.pid) });

function framedEntries(
	database: Queryable,
	entries: readonly AuditPlaced[],
	{ transport }: LogServer
): string[] {
	const actorIds = entries.flatMap(({ actorUserId }) =>
		actorUserId === null ? [] : [actorUserId]
	);
	const names = userNames(database, [...new Set(actorIds)]);
	const from = source();
	return entries.map(({ actorUserId, position: _position, ...entry }) => {
		const actor: SyslogEntry['actor'] =
			actorUserId === null
				? { kind: 'system' }
				: { kind: 'user', id: actorUserId, name: names.get(actorUserId) ?? 'unknown' };
		return framedMessage({ ...entry, actor }, from, transport);
	});
}

/**
 * Sends one test message with the saved settings, on or off, over a connection of its own, and
 * says why when it does not work. Over TLS and TCP "sent" means the log server took the
 * connection and kept it; over UDP only that nothing said no.
 */
export async function sendTestLogMessage(
	database: Queryable,
	actor: { id: string; name: string },
	timeouts: SyslogTimeouts,
	now: number
): Promise<LogForwardingTestResult> {
	const server = readRow(database);
	if (server === undefined || server.host === '') {
		return { kind: 'failed', error: 'Enter the log server and save it first.' };
	}
	const opened = await openSyslog(server, timeouts);
	if (opened.kind === 'failed') {
		return opened;
	}
	const { connection } = opened;
	const message = framedMessage(
		{
			id: crypto.randomUUID(),
			at: new Date(now),
			kind: 'log-forwarding-test',
			actor: { kind: 'user', id: actor.id, name: actor.name },
			target: 'A test message from BMuster',
			machineId: null,
			detail: {}
		},
		source(),
		server.transport
	);
	const handed = await connection.send([message]);
	const kept =
		handed.kind === 'failed' ? handed : await connection.stillOpenAfter(timeouts.settleMs);
	connection.close();
	return kept.kind === 'failed' ? kept : { kind: 'sent' };
}

export type LogForwarder = {
	/** Sends what is waiting, unless a run is going or it is too soon to try again. Never rejects. */
	run: () => Promise<void>;
	stop: () => void;
};

/** The worker's memory: what it is connected to, and how long to leave a failing server alone. */
type Link = {
	server: LogServer;
	connection: SyslogConnection | undefined;
	failures: number;
	retryAt: number;
};

export function logForwarder(
	database: AppDatabase,
	timeouts: SyslogTimeouts,
	now: () => number
): LogForwarder {
	let link: Link | undefined;
	let running = false;

	const drop = (): void => {
		link?.connection?.close();
		link = undefined;
	};

	/** The link to this server; one to a server that was changed is closed. */
	const linkTo = (server: LogServer): Link => {
		if (link === undefined || !sameServer(link.server, server)) {
			drop();
			link = { server, connection: undefined, failures: 0, retryAt: 0 };
		}
		return link;
	};

	const failed = (current: Link, error: string): void => {
		current.connection?.close();
		current.connection = undefined;
		current.failures += 1;
		const pause = Math.min(FIRST_RETRY_MS * 2 ** (current.failures - 1), LONGEST_RETRY_MS);
		current.retryAt = now() + pause;
		if (current.failures === 1) {
			serverLog(
				'warn',
				'logs',
				`Log forwarding does not get through and will keep trying: ${error}`
			);
		}
		// Only while these are still the settings: the reason is not about a server set meanwhile.
		const row = readRow(database);
		if (row !== undefined && sameServer(row, current.server)) {
			database
				.update(logForwarding)
				.set({ lastError: error })
				.where(eq(logForwarding.id, ROW))
				.run();
		}
	};

	const connected = async (current: Link): Promise<SyslogConnection | undefined> => {
		if (current.connection?.isOpen() === true) {
			return current.connection;
		}
		current.connection?.close();
		const opened = await openSyslog(current.server, timeouts);
		if (opened.kind === 'failed') {
			failed(current, opened.error);
			return undefined;
		}
		current.connection = opened.connection;
		return opened.connection;
	};

	/** Sends the next entries; false when there are none or they did not go. */
	const sendBatch = async (): Promise<boolean> => {
		const before = readRow(database);
		if (before?.enabled !== true) {
			drop();
			return false;
		}
		const current = linkTo(before);
		if (now() < current.retryAt || auditAfter(database, before.position, 1).length === 0) {
			return false;
		}
		const connection = await connected(current);
		// Connecting takes a while: what it was for may have been changed or turned off.
		const row = readRow(database);
		if (connection === undefined || row?.enabled !== true || !sameServer(row, current.server)) {
			return false;
		}
		const entries = auditAfter(database, row.position, BATCH);
		const last = entries.at(-1);
		if (last === undefined) {
			return false;
		}
		const handed = await connection.send(framedEntries(database, entries, current.server));
		if (handed.kind === 'failed') {
			failed(current, handed.error);
			return false;
		}
		if (current.failures > 0) {
			serverLog('info', 'logs', 'Log forwarding gets through again.');
			current.failures = 0;
		}
		database
			.update(logForwarding)
			.set({ position: last.position, lastSentAt: new Date(now()), lastError: null })
			.where(and(eq(logForwarding.id, ROW), eq(logForwarding.position, row.position)))
			.run();
		return true;
	};

	return {
		run: async () => {
			if (running) {
				return;
			}
			running = true;
			try {
				let batches = 0;
				while (batches < BATCHES_A_RUN && (await sendBatch())) {
					batches += 1;
				}
				// A datagram socket keeps the address it found; the next run looks it up again.
				if (link?.server.transport === 'udp') {
					link.connection?.close();
					link.connection = undefined;
				}
			} catch (error) {
				// An error nobody catches in a timer would end the whole server.
				serverLog(
					'error',
					'logs',
					`Log forwarding stopped and will be tried again: ${String(error)}`
				);
			} finally {
				running = false;
			}
		},
		stop: drop
	};
}

let started = false;

/** Starts forwarding once per process (the dev server may call init again). */
export function startLogForwarding(database: AppDatabase): void {
	if (started) {
		return;
	}
	started = true;
	const forwarder = logForwarder(database, SYSLOG_TIMEOUTS, () => Date.now());
	setInterval(() => void forwarder.run(), POLL_MS).unref();
}

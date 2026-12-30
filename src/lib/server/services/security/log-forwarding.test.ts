import { createServer, type AddressInfo } from 'node:net';
import { setTimeout } from 'node:timers/promises';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LogForwardingRequest } from '#lib/schemas/security/log-forwarding.ts';
import type { AppDatabase } from '#lib/server/database/connection.ts';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import {
	bodyOf,
	certificateFor,
	datagramSink,
	LOCAL_NAMES,
	streamSink,
	targetsOf,
	type LogSink
} from '#tests/helpers/log-server.ts';
import { addTestUser, changedBy, NOW } from '#tests/helpers/people.ts';
import { auditEntries, logForwarding } from '../../database/schema.ts';
import { listAudit, recordAudit } from '../audit/audit.ts';
import { serverLog } from '../logs/server-log.ts';
import { unseenAlerts } from '../notifications/security-alerts.ts';
import {
	logForwarder,
	logForwardingView,
	saveLogForwarding,
	sendTestLogMessage,
	type LogForwarder
} from './log-forwarding.ts';
import { openSyslog, type SyslogTimeouts } from './syslog-connection.ts';

/** Forwarding Activity to a log server (SPEC-SECURITY-TAB ST13 to ST15), over real sockets. */

vi.mock('../logs/server-log.ts', async (original) => ({
	...(await original<object>()),
	serverLog: vi.fn()
}));

const TIMEOUTS: SyslogTimeouts = { connectMs: 2_000, writeMs: 2_000, settleMs: 50 };

const cleanUps: (() => unknown)[] = [];
afterEach(async () => {
	for (const cleanUp of cleanUps.splice(0).reverse()) await cleanUp();
	vi.mocked(serverLog).mockClear();
});

const kept = <T extends LogSink>(sink: T): T => {
	cleanUps.push(sink.close);
	return sink;
};

const tcpSink = async (port = 0) => kept(await streamSink(port, undefined));

/** A port nothing listens on. */
async function freePort(): Promise<number> {
	const sink = await streamSink(0, undefined);
	await sink.close();
	return sink.port;
}

const to = (port: number, other: Partial<LogForwardingRequest> = {}): LogForwardingRequest => ({
	enabled: true,
	host: '127.0.0.1',
	port,
	transport: 'tcp',
	caPem: null,
	...other
});

function happened(database: AppDatabase, target: string, detail: Record<string, string> = {}) {
	recordAudit(
		database,
		{ actor: { kind: 'system' }, kind: 'machine-online', target, machineId: null, detail },
		NOW
	);
}

async function setUp() {
	const database = testDatabase();
	const ada = await addTestUser(database, {
		email: 'ada@example.com',
		role: 'admin',
		password: null
	});
	const clock = { now: NOW };
	const forwarder: LogForwarder = logForwarder(database, TIMEOUTS, () => clock.now);
	cleanUps.push(forwarder.stop);
	const save = (input: LogForwardingRequest) =>
		saveLogForwarding(database, changedBy(ada.id), input, NOW);
	return { database, ada, clock, forwarder, save };
}

const place = (database: AppDatabase) => database.select().from(logForwarding).get()?.position;

const SETTING = 'Log forwarding';

describe('ST13: what a log server receives', () => {
	it('ST13: TCP: each entry is one counted message, with who did it', async () => {
		const { database, ada, forwarder, save } = await setUp();
		const sink = await tcpSink();
		save(to(sink.port));
		happened(database, 'one\n<13>1 - - - - - - two', { reason: 'line\r\nbreak' });
		await forwarder.run();
		await expect.poll(() => targetsOf(sink)).toEqual([SETTING, 'one\n<13>1 - - - - - - two']);
		expect(bodyOf(sink.messages[0] ?? '')).toMatchObject({
			kind: 'setting-changed',
			actor: { kind: 'user', id: ada.id, name: 'ada' }
		});
		expect(bodyOf(sink.messages[1] ?? '')).toMatchObject({
			actor: { kind: 'system' },
			detail: { reason: 'line\r\nbreak' }
		});
		expect(logForwardingView(database)).toMatchObject({
			lastSentAtIso: new Date(NOW).toISOString(),
			lastError: null
		});
	});

	it('ST13: TLS with a private authority', async () => {
		const { database, forwarder, save } = await setUp();
		const certificate = certificateFor(LOCAL_NAMES);
		const sink = kept(await streamSink(0, certificate));
		save(to(sink.port, { transport: 'tls', host: 'localhost', caPem: certificate.certificatePem }));
		happened(database, 'PC-1');
		await forwarder.run();
		await expect.poll(() => targetsOf(sink)).toEqual([SETTING, 'PC-1']);
	});

	it('ST13: UDP: one datagram for each entry, small enough to stay whole', async () => {
		const { database, forwarder, save } = await setUp();
		const sink = kept(await datagramSink());
		save(to(sink.port, { transport: 'udp' }));
		happened(database, 'PC-1', { output: 'x'.repeat(20_000) });
		await forwarder.run();
		await expect.poll(() => targetsOf(sink)).toEqual([SETTING, 'PC-1']);
		expect(sink.messages.every((message) => message.startsWith('<110>1 '))).toBe(true);
		expect(Math.max(...sink.messages.map(({ length }) => length))).toBeLessThanOrEqual(1232);
	});
});

describe('ST14: nothing is skipped, and nothing goes to the wrong server', () => {
	it('ST14: entries wait while the log server is away, and all arrive in order', async () => {
		const { database, clock, forwarder, save } = await setUp();
		const port = await freePort();
		save(to(port));
		const names = Array.from({ length: 250 }, (_, index) => `PC-${index}`);
		for (const name of names) happened(database, name);
		const before = place(database);
		await forwarder.run();
		expect(logForwardingView(database)).toMatchObject({
			lastSentAtIso: null,
			lastError: expect.stringContaining('ECONNREFUSED') as unknown
		});
		expect(place(database)).toBe(before);

		const sink = await tcpSink(port);
		await forwarder.run();
		expect(sink.connections).toBe(0);
		clock.now += 5_000;
		await forwarder.run();
		await expect.poll(() => targetsOf(sink)).toEqual([SETTING, ...names]);
		expect(logForwardingView(database).lastError).toBeNull();
	});

	it('ST14: waits longer after each failure, five minutes at most, and logs it once', async () => {
		const { clock, forwarder, save, database } = await setUp();
		const port = await freePort();
		save(to(port));
		const tries: number[] = [];
		const start = clock.now;
		for (; clock.now < start + 1_600_000; clock.now += 5_000) {
			database.update(logForwarding).set({ lastError: null }).run();
			await forwarder.run();
			if (logForwardingView(database).lastError !== null) tries.push((clock.now - start) / 1000);
		}
		expect(tries).toEqual([0, 5, 15, 35, 75, 155, 315, 615, 915, 1215, 1515]);
		expect(vi.mocked(serverLog)).toHaveBeenCalledTimes(1);
	}, 60_000);

	it('ST14: keeps one connection open, and opens another when it breaks', async () => {
		const { database, forwarder, save } = await setUp();
		const sink = await tcpSink();
		save(to(sink.port));
		await forwarder.run();
		happened(database, 'PC-1');
		await forwarder.run();
		await expect.poll(() => targetsOf(sink)).toEqual([SETTING, 'PC-1']);
		expect(sink.connections).toBe(1);

		sink.hangUp();
		await setTimeout(100);
		happened(database, 'PC-2');
		await forwarder.run();
		await expect.poll(() => targetsOf(sink)).toEqual([SETTING, 'PC-1', 'PC-2']);
		expect(sink.connections).toBe(2);
	});

	const OTHER = { commonName: 'x', dnsNames: ['other.example.com'], ipAddresses: ['192.0.2.1'] };
	const LONG_AGO = Date.now() - 20 * 365 * 24 * 60 * 60_000;
	const right = certificateFor(LOCAL_NAMES);
	const wrongName = certificateFor(OTHER);
	const expired = certificateFor(LOCAL_NAMES, LONG_AGO);
	it.each([
		['from no known authority', right, null, 'DEPTH_ZERO_SELF_SIGNED_CERT'],
		['from another authority than the pasted one', right, wrongName.certificatePem, 'SELF_SIGNED'],
		['for another name', wrongName, wrongName.certificatePem, 'ERR_TLS_CERT_ALTNAME_INVALID'],
		['out of date', expired, expired.certificatePem, 'CERT_HAS_EXPIRED']
	])('ST14: a certificate %s sends nothing', async (_name, served, caPem, code) => {
		// The switch that turns checking off for the whole of Node does not work here.
		vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
		for (const host of ['localhost', '127.0.0.1']) {
			const { database, ada, forwarder, save } = await setUp();
			const sink = kept(await streamSink(0, served));
			save(to(sink.port, { transport: 'tls', host, caPem }));
			const before = place(database);
			await forwarder.run();
			expect(logForwardingView(database).lastError).toContain(code);
			expect(await sendTestLogMessage(database, ada, TIMEOUTS, NOW)).toEqual({
				kind: 'failed',
				error: expect.stringContaining('Nothing was sent.') as unknown
			});
			expect(place(database)).toBe(before);
			expect(sink.bytes).toBe(0);
		}
	});

	it('ST14: a server that accepts and hangs up at once is given nothing', async () => {
		const { database, forwarder, save } = await setUp();
		const server = createServer((socket) => socket.end());
		await new Promise<void>((resolve) => {
			server.listen(0, '127.0.0.1', resolve);
		});
		cleanUps.push(() => server.close());
		save(to((server.address() as AddressInfo).port));
		const before = place(database);
		await forwarder.run();
		expect(place(database)).toBe(before);
		expect(logForwardingView(database).lastError).toMatch(/closed the connection|hung up/);
	});

	it('ST14: starts from now when first turned on, and from its place after a pause', async () => {
		const { database, forwarder, save } = await setUp();
		const sink = await tcpSink();
		happened(database, 'long ago');
		save(to(sink.port, { enabled: false }));
		happened(database, 'before it was on');
		save(to(sink.port));
		await forwarder.run();
		save(to(sink.port, { enabled: false }));
		happened(database, 'while it was off');
		await forwarder.run();
		await expect.poll(() => targetsOf(sink)).toEqual([SETTING]);
		save(to(sink.port));
		await forwarder.run();
		await expect
			.poll(() => targetsOf(sink))
			.toEqual([SETTING, SETTING, 'while it was off', SETTING]);
	});

	it('ST14: a new server set while the old one fails is tried at once', async () => {
		const { forwarder, save, database } = await setUp();
		save(to(await freePort()));
		await forwarder.run();
		const sink = await tcpSink();
		save(to(sink.port));
		expect(logForwardingView(database).lastError).toBeNull();
		await forwarder.run();
		await expect.poll(() => targetsOf(sink)).toEqual([SETTING, SETTING]);
	});

	it('ST14: a row this version cannot read is still forwarded', async () => {
		const { database, forwarder, save } = await setUp();
		const sink = await tcpSink();
		save(to(sink.port));
		happened(database, 'odd');
		database
			.update(auditEntries)
			.set({ kind: 'from-a-newer-version', detail: 'not json' })
			.where(eq(auditEntries.target, 'odd'))
			.run();
		happened(database, 'next');
		await forwarder.run();
		await expect.poll(() => targetsOf(sink)).toEqual([SETTING, 'odd', 'next']);
		expect(bodyOf(sink.messages[1] ?? '')).toMatchObject({ detail: { unreadable: 'not json' } });
	});

	it('ST14: a run never rejects, and the log never holds an entry', async () => {
		const { database, forwarder, save } = await setUp();
		save(to(await freePort()));
		happened(database, 'a private name');
		await forwarder.run();
		database.$client.close();
		await expect(forwarder.run()).resolves.toBeUndefined();
		const logged = JSON.stringify(vi.mocked(serverLog).mock.calls);
		expect(vi.mocked(serverLog)).toHaveBeenCalledTimes(2);
		expect(logged).not.toContain('a private name');
	});

	it('ST14: a server that says nothing, or stops reading, is given up on', async () => {
		const server = createServer((socket) => {
			socket.pause();
			socket.on('error', () => undefined);
			cleanUps.push(() => socket.destroy());
		});
		await new Promise<void>((resolve) => {
			server.listen(0, '127.0.0.1', resolve);
		});
		cleanUps.push(() => server.close());
		const { port } = server.address() as AddressInfo;
		const quick = { connectMs: 300, writeMs: 300, settleMs: 10 };
		const silent = { host: '127.0.0.1', port, caPem: null };
		expect(await openSyslog({ ...silent, transport: 'tls' }, quick)).toEqual({
			kind: 'failed',
			error: expect.stringContaining('did not answer within 0.3 seconds') as unknown
		});
		const opened = await openSyslog({ ...silent, transport: 'tcp' }, quick);
		if (opened.kind === 'failed') throw new Error(opened.error);
		// The operating system takes some of it, how much depending on which it is.
		let sent = await opened.connection.send(['x'.repeat(10_000_000)]);
		for (let more = 0; more < 20 && sent.kind === 'done'; more += 1) {
			sent = await opened.connection.send(['x'.repeat(10_000_000)]);
		}
		expect(sent).toEqual({
			kind: 'failed',
			error: expect.stringContaining('stopped taking messages') as unknown
		});
		expect(opened.connection.isOpen()).toBe(false);
	});
});

describe('the test message', () => {
	it('ST14: is sent with the saved settings while forwarding is off, and moves nothing', async () => {
		const { database, ada, save } = await setUp();
		const sink = await tcpSink();
		expect(await sendTestLogMessage(database, ada, TIMEOUTS, NOW)).toMatchObject({
			kind: 'failed'
		});
		save(to(sink.port, { enabled: false }));
		expect(await sendTestLogMessage(database, ada, TIMEOUTS, NOW)).toEqual({ kind: 'sent' });
		await expect.poll(() => targetsOf(sink)).toEqual(['A test message from BMuster']);
		expect(place(database)).toBe(0);
	});

	it.each([
		['tcp', '127.0.0.1', /refused the connection.*ECONNREFUSED/],
		['tls', '127.0.0.1', /refused the connection.*ECONNREFUSED/],
		['tcp', 'no-such-host.invalid', /No address was found for no-such-host.invalid/],
		['udp', 'no-such-host.invalid', /No address was found for no-such-host.invalid/]
	] as const)(
		'ST14: says why %s to %s fails',
		async (transport, host, reason) => {
			const { database, ada, save } = await setUp();
			save(to(await freePort(), { transport, host }));
			const slow = { ...TIMEOUTS, connectMs: 15_000 };
			expect(await sendTestLogMessage(database, ada, slow, NOW)).toEqual({
				kind: 'failed',
				error: expect.stringMatching(reason) as unknown
			});
		},
		20_000
	);

	it('ST14: TLS to a log server that speaks plain TCP is explained', async () => {
		const { database, ada, save } = await setUp();
		const server = createServer((socket) => {
			socket.on('error', () => undefined);
			socket.end('not TLS at all\n');
		});
		await new Promise<void>((resolve) => {
			server.listen(0, '127.0.0.1', resolve);
		});
		cleanUps.push(() => server.close());
		save(to((server.address() as AddressInfo).port, { transport: 'tls' }));
		expect(await sendTestLogMessage(database, ada, TIMEOUTS, NOW)).toEqual({
			kind: 'failed',
			error: expect.stringMatching(/may not use TLS on this port/) as unknown
		});
	});
});

describe('ST15: saving the settings', () => {
	it('ST15: is audited without the certificate and alerts admins; the same again does neither', async () => {
		const { database, ada, save } = await setUp();
		const { certificatePem } = certificateFor(LOCAL_NAMES);
		const input = to(6514, { transport: 'tls', host: 'logs.example.com', caPem: certificatePem });
		expect(save(input)).toMatchObject({ kind: 'saved', forwarding: { ...input } });
		save(input);
		const entries = listAudit(database, 10);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			kind: 'setting-changed',
			actorUserId: ada.id,
			target: SETTING,
			detail: {
				from: 'off',
				to: expect.stringMatching(
					/^on, TLS to logs\.example\.com port 6514, own authority [0-9A-F:]{95}$/
				) as unknown
			}
		});
		expect(unseenAlerts(database, ada.id).map(({ summary }) => summary)).toEqual([
			'A setting changed: Log forwarding.'
		]);
	});

	it('ST15: a certificate that cannot be read is refused', async () => {
		const { database, save } = await setUp();
		const caPem = '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n';
		expect(save(to(6514, { transport: 'tls', caPem }))).toMatchObject({ kind: 'refused' });
		expect(listAudit(database, 10)).toEqual([]);
	});
});

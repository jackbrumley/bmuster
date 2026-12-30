import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ServerSocketMessage } from '#lib/schemas/agents/agent-protocol.ts';
import { closeSocket, openSocket } from '#tests/helpers/live-socket.ts';
import { grantAccess } from '#tests/helpers/access.ts';
import { enrolFakeAgent, testDatabase } from '#tests/helpers/fake-agent.ts';
import { addTestUser, CLIENT, NOW, signedIn } from '#tests/helpers/people.ts';
import { agentConnected, agentDisconnected, type LivePeer } from '../agents/live-agents.ts';
import { serverKey } from '../agents/server-keys.ts';
import { verifySignature } from '../agents/signing.ts';
import { listAudit } from '../audit/audit.ts';
import { toConsoleUser } from '../users/users.ts';
import { createRelay, RELAY_LIMITS } from './relay.ts';
import type { RelayPeer } from './relay-session.ts';
import { updateSetting } from '../settings/settings.ts';
import { closeSessionsCutByRestart } from './session-audit.ts';
import { startSession as signIn } from '../auth/sessions.ts';
import {
	browserTicketFor,
	MAX_SESSIONS_PER_PERSON,
	openDesktopSession,
	openTerminalSession
} from './sessions.ts';

const SECRETS_KEY = Buffer.alloc(32, 3);
const TERMINAL = { kind: 'terminal', shell: 'bash', cols: 80, rows: 24 } as const;
const CONTROL = { kind: 'desktop', mode: 'control' } as const;
const WATCH = { kind: 'desktop', mode: 'watch' } as const;

const connected: { machineId: string; peer: LivePeer }[] = [];

afterEach(() => {
	for (const { machineId, peer } of connected.splice(0)) {
		agentDisconnected(machineId, peer);
	}
	vi.useRealTimers();
});

/** Connects a pretend live socket for the machine; returns what the server sends it. */
function connect(machineId: string): ServerSocketMessage[] {
	const sent: ServerSocketMessage[] = [];
	const peer: LivePeer = {
		send: (message) => sent.push(message),
		close: () => undefined
	};
	agentConnected(machineId, peer);
	connected.push({ machineId, peer });
	return sent;
}

async function setUp() {
	const database = testDatabase();
	const admin = toConsoleUser(
		await addTestUser(database, { email: 'ada@example.com', role: 'admin', password: null })
	);
	const pat = toConsoleUser(
		await addTestUser(database, { email: 'pat@example.com', role: 'member', password: null })
	);
	const machineId = enrolFakeAgent(database, NOW).machineId;
	const relay = createRelay(RELAY_LIMITS);
	return { database, admin, pat, machineId, relay };
}

function quietPeer(): RelayPeer {
	return {
		sendText: () => undefined,
		sendBytes: (_data, sent) => {
			sent();
		},
		pause: () => undefined,
		resume: () => undefined,
		close: () => undefined
	};
}

describe('who may open a terminal (T2)', () => {
	it('admins always', async () => {
		const { database, admin, machineId, relay } = await setUp();
		connect(machineId);
		const result = openTerminalSession(
			database,
			relay,
			SECRETS_KEY,
			signedIn(database, admin),
			machineId,
			TERMINAL,
			'192.0.2.1',
			NOW
		);
		expect(result.kind).toBe('opened');
	});

	it('members with the terminal permission; others are told why, and hidden machines stay hidden', async () => {
		const { database, admin, pat, machineId, relay } = await setUp();
		connect(machineId);
		const open = () =>
			openTerminalSession(
				database,
				relay,
				SECRETS_KEY,
				signedIn(database, pat),
				machineId,
				TERMINAL,
				'192.0.2.1',
				NOW
			);
		expect(open()).toMatchObject({ kind: 'refused', status: 404 });
		grantAccess(database, {
			adminId: admin.id,
			name: 'Helpdesk',
			memberIds: [pat.id],
			machineIds: [machineId],
			permissions: ['view', 'files'],
			consent: 'unattended'
		});
		expect(open()).toMatchObject({
			kind: 'refused',
			status: 403,
			message: "You don't have permission to open a terminal on this machine."
		});
		grantAccess(database, {
			adminId: admin.id,
			name: 'Engineers',
			memberIds: [pat.id],
			machineIds: [machineId],
			permissions: ['view', 'terminal'],
			consent: 'unattended'
		});
		expect(open().kind).toBe('opened');
	});

	it('refuses an offline machine and a shell the machine does not offer', async () => {
		const { database, admin, machineId, relay } = await setUp();
		expect(
			openTerminalSession(
				database,
				relay,
				SECRETS_KEY,
				signedIn(database, admin),
				machineId,
				TERMINAL,
				'ip',
				NOW
			)
		).toMatchObject({
			kind: 'refused',
			status: 503,
			message: 'This machine is offline.'
		});
		connect(machineId);
		expect(
			openTerminalSession(
				database,
				relay,
				SECRETS_KEY,
				signedIn(database, admin),
				machineId,
				{ ...TERMINAL, shell: 'powershell' },
				'ip',
				NOW
			)
		).toMatchObject({ kind: 'refused', status: 400 });
	});

	it('SPEC-PRESENCE P9: refuses a reconnecting machine, saying so', async () => {
		const { database, admin, machineId, relay } = await setUp();
		openSocket(database, machineId, null, Date.now());
		closeSocket(database, machineId, Date.now());
		expect(
			openTerminalSession(
				database,
				relay,
				SECRETS_KEY,
				signedIn(database, admin),
				machineId,
				TERMINAL,
				'ip',
				NOW
			)
		).toMatchObject({
			kind: 'refused',
			status: 503,
			message: 'This machine is reconnecting. Try again in a moment.'
		});
	});
});

describe('the signed ticket (T3)', () => {
	it('goes to the agent on its live socket, signed by the server key it learnt at enrolment', async () => {
		const { database, admin, machineId, relay } = await setUp();
		const sent = connect(machineId);
		const result = openTerminalSession(
			database,
			relay,
			SECRETS_KEY,
			signedIn(database, admin),
			machineId,
			TERMINAL,
			'192.0.2.1',
			NOW
		);
		if (result.kind !== 'opened') throw new Error(result.message);
		const message = sent.find((item) => item.type === 'session-open');
		if (message?.type !== 'session-open') throw new Error('no session-open sent');

		const json = Buffer.from(message.ticket, 'base64');
		const signed = Buffer.concat([Buffer.from('BMUSTER-TICKET-1\n'), json]);
		const { publicKeyBase64 } = serverKey(database, SECRETS_KEY, NOW);
		expect(verifySignature(publicKeyBase64, signed, Buffer.from(message.signature, 'base64'))).toBe(
			true
		);
		expect(JSON.parse(json.toString('utf8'))).toEqual({
			sessionId: result.reply.sessionId,
			machineId,
			user: { id: admin.id, name: admin.name },
			permissions: [
				'view',
				'terminal',
				'desktop-view',
				'desktop-control',
				'files',
				'share-links',
				'run-commands'
			],
			runAs: { kind: 'admin' },
			issuedAtMs: NOW,
			expiresAtMs: NOW + 60_000,
			purpose: { kind: 'terminal', shell: 'bash', cols: 80, rows: 24 }
		});
	});
});

describe('browser tickets for reloads (T4)', () => {
	it('are given only to the person whose session it is, and say how it ended afterwards', async () => {
		const { database, admin, pat, machineId, relay } = await setUp();
		connect(machineId);
		const result = openTerminalSession(
			database,
			relay,
			SECRETS_KEY,
			signedIn(database, admin),
			machineId,
			TERMINAL,
			'ip',
			NOW
		);
		if (result.kind !== 'opened') throw new Error(result.message);
		const sessionId = result.reply.sessionId;
		signIn(database, admin.id, false, CLIENT, NOW);
		expect(browserTicketFor(database, relay, admin, sessionId, NOW).kind).toBe('issued');
		expect(browserTicketFor(database, relay, pat, sessionId, NOW)).toEqual({
			kind: 'ended',
			message: 'This session has ended.'
		});
		relay.end(sessionId, 'idle', 'The session ended after 60 minutes with no input.');
		expect(browserTicketFor(database, relay, admin, sessionId, NOW)).toEqual({
			kind: 'ended',
			message: 'The session ended after 60 minutes with no input.'
		});
	});
});

describe('audit (T7)', () => {
	it('records who opened which shell from where, and how and when it ended, never its content', async () => {
		vi.useFakeTimers({ now: NOW });
		const { database, admin, machineId, relay } = await setUp();
		connect(machineId);
		const result = openTerminalSession(
			database,
			relay,
			SECRETS_KEY,
			signedIn(database, admin),
			machineId,
			TERMINAL,
			'192.0.2.1',
			NOW
		);
		if (result.kind !== 'opened') throw new Error(result.message);
		const sessionId = result.reply.sessionId;
		const agent = quietPeer();
		const browser = quietPeer();
		relay.attachAgent(sessionId, machineId, agent);
		relay.redeemBrowserTicket(sessionId, result.reply.browserTicket);
		relay.attachBrowser(sessionId, browser);
		relay.fromBrowser(sessionId, browser, Buffer.from('cat /etc/shadow\r'));
		relay.fromAgent(sessionId, agent, Buffer.from('secret output'));
		vi.advanceTimersByTime(125_000);
		relay.agentText(sessionId, agent, '{"type":"exited","code":0}');

		const entries = listAudit(database, 10).filter((entry) => entry.kind.startsWith('session-'));
		expect(entries.map((entry) => entry.kind)).toEqual(['session-ended', 'session-opened']);
		expect(entries[1]).toMatchObject({
			actorUserId: admin.id,
			target: 'Test machine',
			detail: {
				type: 'terminal',
				shell: 'bash',
				'run as': 'Administrator (root or SYSTEM)',
				from: '192.0.2.1'
			}
		});
		expect(entries[0]).toMatchObject({
			actorUserId: admin.id,
			detail: {
				duration: '2 min 5 s',
				ended: 'The shell exited',
				'bytes in': '16',
				'bytes out': '13'
			}
		});
		const everything = JSON.stringify(listAudit(database, 100));
		expect(everything).not.toContain('shadow');
		expect(everything).not.toContain('secret output');
	});
});

describe('sessions cut off by a server restart (T9)', () => {
	it('are closed at the next start, once; ended and still-running sessions are left alone', async () => {
		vi.useFakeTimers({ now: NOW });
		const { database, admin, machineId, relay } = await setUp();
		connect(machineId);
		const open = () => {
			const result = openTerminalSession(
				database,
				relay,
				SECRETS_KEY,
				signedIn(database, admin, Date.now()),
				machineId,
				TERMINAL,
				'192.0.2.1',
				Date.now()
			);
			if (result.kind !== 'opened') throw new Error(result.message);
			return result.reply.sessionId;
		};
		const finished = open();
		const agent = quietPeer();
		relay.attachAgent(finished, machineId, agent);
		relay.agentText(finished, agent, '{"type":"exited","code":0}');
		const cut = open();
		const running = open();
		const isRunning = (sessionId: string) => sessionId === running;

		// The server stops: the relay is gone with the process, and nothing wrote the end.
		const restartAt = NOW + 3_600_000;
		expect(closeSessionsCutByRestart(database, isRunning, restartAt)).toBe(1);
		expect(closeSessionsCutByRestart(database, isRunning, restartAt + 1000)).toBe(0);

		const ends = listAudit(database, 20).filter((entry) => entry.kind === 'session-ended');
		expect(ends.map((entry) => entry.detail['session'])).toEqual([cut, finished]);
		expect(ends[0]).toMatchObject({
			actorUserId: admin.id,
			target: 'Test machine',
			at: new Date(restartAt),
			detail: {
				type: 'terminal',
				session: cut,
				from: '192.0.2.1',
				duration: 'unknown',
				ended: 'The server restarted'
			}
		});
	});
});

/** The ticket JSON the agent was sent for the last session-open. */
function lastTicket(sent: ServerSocketMessage[]): Record<string, unknown> {
	const message = sent.findLast((item) => item.type === 'session-open');
	if (message?.type !== 'session-open') throw new Error('no session-open sent');
	return JSON.parse(Buffer.from(message.ticket, 'base64').toString('utf8')) as Record<
		string,
		unknown
	>;
}

describe('desktop tickets (SPEC-DESKTOP R2, R3)', () => {
	it('admins control unattended, with the notice setting, and may ask to only watch', async () => {
		const { database, admin, machineId, relay } = await setUp();
		const sent = connect(machineId);
		const open = (request: typeof CONTROL | typeof WATCH) =>
			openDesktopSession(
				database,
				relay,
				SECRETS_KEY,
				signedIn(database, admin),
				machineId,
				request,
				'ip',
				NOW
			);
		expect(open(CONTROL).kind).toBe('opened');
		expect(lastTicket(sent)).toMatchObject({
			// SPEC-SESSION-FILES 3.4: a control ticket names files when the person has it.
			permissions: ['desktop-view', 'desktop-control', 'files'],
			purpose: { kind: 'desktop', consent: 'unattended', notice: true }
		});
		updateSetting(database, admin.id, 'connectedNotice', false, NOW);
		expect(open(WATCH).kind).toBe('opened');
		expect(lastTicket(sent)).toMatchObject({
			permissions: ['desktop-view'],
			purpose: { kind: 'desktop', consent: 'unattended', notice: false }
		});
		// The first had no browser, so the second took its place (SPEC-PHONE-SESSIONS A2).
		expect(relay.inUse(machineId)).toEqual([
			{ kind: 'desktop', mode: 'watch', userName: admin.name }
		]);
	});

	it('members get what their rules give: watch needs desktop-view, control desktop-control', async () => {
		const { database, admin, pat, machineId, relay } = await setUp();
		const sent = connect(machineId);
		const open = (request: typeof CONTROL | typeof WATCH) =>
			openDesktopSession(
				database,
				relay,
				SECRETS_KEY,
				signedIn(database, pat),
				machineId,
				request,
				'ip',
				NOW
			);
		expect(open(WATCH)).toMatchObject({ kind: 'refused', status: 404 });
		grantAccess(database, {
			adminId: admin.id,
			name: 'Helpdesk',
			memberIds: [pat.id],
			machineIds: [machineId],
			permissions: ['view'],
			consent: 'unattended'
		});
		expect(open(WATCH)).toMatchObject({
			kind: 'refused',
			status: 403,
			message: "You don't have permission to watch this machine's screen."
		});
		grantAccess(database, {
			adminId: admin.id,
			name: 'Watchers',
			memberIds: [pat.id],
			machineIds: [machineId],
			permissions: ['view', 'desktop-view'],
			consent: 'unattended'
		});
		expect(open(CONTROL)).toMatchObject({
			kind: 'refused',
			status: 403,
			message: "You don't have permission to control this machine's screen."
		});
		expect(open(WATCH).kind).toBe('opened');
		expect(lastTicket(sent)).toMatchObject({ permissions: ['desktop-view'] });
	});

	it('refuses a session whose rules ask first, until consent prompts exist (R12)', async () => {
		const { database, admin, pat, machineId, relay } = await setUp();
		const sent = connect(machineId);
		grantAccess(database, {
			adminId: admin.id,
			name: 'Ask first',
			memberIds: [pat.id],
			machineIds: [machineId],
			permissions: ['view', 'desktop-control'],
			consent: 'ask'
		});
		const result = openDesktopSession(
			database,
			relay,
			SECRETS_KEY,
			signedIn(database, pat),
			machineId,
			CONTROL,
			'ip',
			NOW
		);
		expect(result).toMatchObject({ kind: 'refused', status: 409 });
		expect(result.kind === 'refused' ? result.message : '').toContain('asks the person');
		expect(sent.filter((item) => item.type === 'session-open')).toEqual([]);
		// An unattended rule for the same permission wins (SPEC-ACCESS: one such rule is enough).
		grantAccess(database, {
			adminId: admin.id,
			name: 'Unattended',
			memberIds: [pat.id],
			machineIds: [machineId],
			permissions: ['view', 'desktop-control'],
			consent: 'unattended'
		});
		expect(
			openDesktopSession(
				database,
				relay,
				SECRETS_KEY,
				signedIn(database, pat),
				machineId,
				CONTROL,
				'ip',
				NOW
			).kind
		).toBe('opened');
	});
});

/** An admin's control session on a connected machine, with its agent socket attached. */
async function openControlDesktop() {
	vi.useFakeTimers({ now: NOW });
	const { database, admin, machineId, relay } = await setUp();
	connect(machineId);
	const result = openDesktopSession(
		database,
		relay,
		SECRETS_KEY,
		signedIn(database, admin),
		machineId,
		CONTROL,
		'192.0.2.1',
		NOW
	);
	if (result.kind !== 'opened') throw new Error(result.message);
	const sessionId = result.reply.sessionId;
	const agent = quietPeer();
	relay.attachAgent(sessionId, machineId, agent);
	return { database, admin, relay, sessionId, agent };
}

describe('desktop copy and paste audit (SPEC-DESKTOP 21)', () => {
	it('C7: one entry per confirmed transfer, with its direction and size, never the text', async () => {
		const { database, admin, relay, sessionId, agent } = await openControlDesktop();
		relay.agentText(sessionId, agent, '{"type":"clipboard-sent","bytes":17}');
		relay.agentText(sessionId, agent, '{"type":"clipboard","text":"hunter2-password"}');

		const entries = listAudit(database, 50).filter((entry) => entry.kind === 'desktop-clipboard');
		expect(entries.map((entry) => entry.detail)).toEqual(
			expect.arrayContaining([
				{ direction: 'to the machine', bytes: '17', session: sessionId },
				{ direction: 'from the machine', bytes: '16', session: sessionId }
			])
		);
		expect(entries).toHaveLength(2);
		expect(entries[0]).toMatchObject({ actorUserId: admin.id, target: 'Test machine' });
		expect(JSON.stringify(listAudit(database, 100))).not.toContain('hunter2');
	});

	it('C34: clipboard sharing is one entry per direction at the end, with counts, never the text', async () => {
		const { database, relay, sessionId, agent } = await openControlDesktop();
		relay.agentText(sessionId, agent, '{"type":"clipboard-changed","text":"hunter2-password"}');
		relay.agentText(sessionId, agent, '{"type":"clipboard-changed","text":"ab"}');
		relay.agentText(sessionId, agent, '{"type":"clipboard-synced","bytes":5}');
		const clipboard = () =>
			listAudit(database, 50).filter((entry) => entry.kind === 'desktop-clipboard');
		expect(clipboard()).toEqual([]);
		relay.agentText(sessionId, agent, '{"type":"ended","reason":"closed"}');
		expect(clipboard().map((entry) => entry.detail)).toEqual(
			expect.arrayContaining([
				{
					direction: 'from the machine',
					via: 'clipboard sharing',
					transfers: '2',
					bytes: '18',
					session: sessionId
				},
				{
					direction: 'to the machine',
					via: 'clipboard sharing',
					transfers: '1',
					bytes: '5',
					session: sessionId
				}
			])
		);
		expect(clipboard()).toHaveLength(2);
		expect(JSON.stringify(listAudit(database, 100))).not.toContain('hunter2');
	});
});

describe('desktop audit (SPEC-DESKTOP R16)', () => {
	it('records the mode, how it ended, and a disconnect at the machine', async () => {
		const { database, admin, relay, sessionId, agent } = await openControlDesktop();
		vi.advanceTimersByTime(42_000);
		relay.agentText(sessionId, agent, '{"type":"ended","reason":"disconnected-at-machine"}');

		const entries = listAudit(database, 50);
		const find = (kind: string) => entries.find((entry) => entry.kind === kind);
		expect(find('session-opened')?.detail).toEqual({
			type: 'desktop',
			mode: 'control',
			consent: 'unattended',
			codec: 'JPEG tiles',
			session: sessionId,
			from: '192.0.2.1'
		});
		expect(find('session-ended')?.detail).toMatchObject({
			duration: '42 s',
			ended: 'Disconnected at the machine'
		});
		expect(find('session-disconnected-at-machine')).toMatchObject({
			actorUserId: null,
			target: 'Test machine',
			detail: { viewer: admin.name, mode: 'control' }
		});
	});
});

describe('held desktops do not pile up (SPEC-PHONE-SESSIONS A2)', () => {
	async function setUpDesktops() {
		const setup = await setUp();
		const { database, relay } = setup;
		const other = toConsoleUser(
			await addTestUser(database, { email: 'kim@example.com', role: 'admin', password: null })
		);
		const otherMachineId = enrolFakeAgent(database, NOW).machineId;
		connect(setup.machineId);
		connect(otherMachineId);
		const open = (user: typeof other, machineId: string) =>
			openDesktopSession(
				database,
				relay,
				SECRETS_KEY,
				signedIn(database, user),
				machineId,
				CONTROL,
				'ip',
				NOW
			);
		const opened = (user: typeof other, machineId: string) => {
			const result = open(user, machineId);
			if (result.kind !== 'opened') throw new Error(result.message);
			return result.reply.sessionId;
		};
		return { ...setup, other, otherMachineId, open, opened };
	}

	it('PS2: a new desktop ends the person’s browserless ones there, and no others', async () => {
		const { database, relay, admin, other, machineId, otherMachineId, opened } =
			await setUpDesktops();
		const inUse = opened(admin, machineId);
		relay.attachBrowser(inUse, quietPeer());
		const left = opened(admin, machineId);
		const browser = quietPeer();
		relay.attachBrowser(left, browser);
		relay.browserClosed(left, browser);
		const elsewhere = opened(admin, otherMachineId);
		const someoneElses = opened(other, machineId);
		const terminal = openTerminalSession(
			database,
			relay,
			SECRETS_KEY,
			signedIn(database, admin),
			machineId,
			TERMINAL,
			'ip',
			NOW
		);
		if (terminal.kind !== 'opened') throw new Error(terminal.message);

		const fresh = opened(admin, machineId);

		expect(relay.isRunning(left)).toBe(false);
		expect(relay.endedSession(left)).toMatchObject({ reason: 'closed' });
		for (const kept of [inUse, elsewhere, someoneElses, terminal.reply.sessionId, fresh]) {
			expect(relay.isRunning(kept)).toBe(true);
		}
	});

	it('PS2: held desktops on the machine do not count towards the person’s limit, and a refusal ends none', async () => {
		const { relay, admin, pat, machineId, otherMachineId, open, opened } = await setUpDesktops();
		for (let count = 1; count < MAX_SESSIONS_PER_PERSON; count += 1) {
			relay.attachBrowser(opened(admin, otherMachineId), quietPeer());
		}
		const held = opened(admin, machineId);
		expect(open(admin, otherMachineId)).toMatchObject({ kind: 'refused', status: 409 });
		expect(open(pat, machineId)).toMatchObject({ kind: 'refused' });
		expect(relay.isRunning(held)).toBe(true);
		expect(open(admin, machineId).kind).toBe('opened');
		expect(relay.isRunning(held)).toBe(false);
	});
});

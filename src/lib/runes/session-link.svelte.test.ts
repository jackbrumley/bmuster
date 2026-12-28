import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpenSessionRequest } from '#lib/schemas/sessions/sessions.ts';
import type * as ApiClient from '#lib/utils/api-client.ts';
import { apiRequest, type ApiResult } from '#lib/utils/api-client.ts';
import { FakeSocket } from '#tests/helpers/fake-socket.ts';
import { consoleSessionRoute, SessionLink } from './session-link.svelte.ts';

vi.mock('#lib/utils/api-client.ts', async (importOriginal) => ({
	...(await importOriginal<typeof ApiClient>()),
	apiRequest: vi.fn()
}));

const MACHINE_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const DESKTOP: OpenSessionRequest = { kind: 'desktop', mode: 'control' };
const KEY = `bmuster.desktop.${MACHINE_ID}`;

const ISSUED = { ok: true, data: { kind: 'issued', browserTicket: 'again' } } as const;
const UNREACHABLE = { ok: false, message: 'Could not reach the server.', status: 0 } as const;

/** The replies to come, in order; ISSUED once they run out. */
let replies: (ApiResult<unknown> | Promise<ApiResult<unknown>>)[];
const links: SessionLink[] = [];

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	vi.stubGlobal('WebSocket', FakeSocket);
	FakeSocket.last = undefined;
	FakeSocket.opened = 0;
	sessionStorage.clear();
	replies = [];
	vi.mocked(apiRequest).mockImplementation(() => Promise.resolve(replies.shift() ?? ISSUED));
});

afterEach(() => {
	for (const link of links.splice(0)) {
		link.detach();
	}
	vi.useRealTimers();
});

function newLink(kind: 'desktop' | 'terminal' = 'desktop') {
	const heard = { ended: vi.fn(), text: vi.fn() };
	const link = new SessionLink(consoleSessionRoute(kind, MACHINE_ID), MACHINE_ID, {
		attached: () => undefined,
		ready: () => undefined,
		binary: () => undefined,
		text: heard.text,
		ended: heard.ended
	});
	links.push(link);
	return { link, heard };
}

function socket(): FakeSocket {
	if (FakeSocket.last === undefined) throw new Error('no socket');
	return FakeSocket.last;
}

function attach(resumed: boolean): void {
	socket().receive(JSON.stringify({ type: 'attached', resumed }));
	socket().receive('{"type":"ready"}');
}

/** Lets waiting replies arrive, and time pass. */
async function pass(ms = 0): Promise<void> {
	await vi.advanceTimersByTimeAsync(ms);
}

/** A running session on an attached socket. */
async function live() {
	const made = newLink();
	replies.push({ ok: true, data: { sessionId: SESSION_ID, browserTicket: 'first' } });
	await made.link.start(DESKTOP, 'control');
	attach(false);
	vi.mocked(apiRequest).mockClear();
	return made;
}

function save(): void {
	sessionStorage.setItem(
		KEY,
		JSON.stringify({ sessionId: SESSION_ID, tag: 'control', sinceMs: 5 })
	);
}

const WAKES: { name: string; wake: () => void }[] = [
	{ name: 'visible', wake: () => document.dispatchEvent(new Event('visibilitychange')) },
	{
		name: 'shown from the back/forward cache',
		wake: () => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
	},
	{ name: 'online', wake: () => window.dispatchEvent(new Event('online')) }
];

describe('coming back to a session (SPEC-PHONE-SESSIONS A3)', () => {
	it('PS3: tries again at once after a drop, then every 2 seconds', async () => {
		const { link } = await live();
		replies.push(UNREACHABLE, UNREACHABLE);
		socket().drop();
		await pass();
		expect(apiRequest).toHaveBeenCalledTimes(1);
		expect(link.connection.kind).toBe('reconnecting');
		await pass(1999);
		expect(apiRequest).toHaveBeenCalledTimes(1);
		await pass(1);
		expect(apiRequest).toHaveBeenCalledTimes(2);
		await pass(2000);
		expect(apiRequest).toHaveBeenCalledTimes(3);
		expect(FakeSocket.opened).toBe(2);
		attach(true);
		expect(link.connection.kind).toBe('live');
	});

	it('PS3: a new socket that drops before it attaches waits 2 seconds, never a tight loop', async () => {
		await live();
		socket().drop();
		await pass();
		expect(FakeSocket.opened).toBe(2);
		socket().drop();
		await pass(1999);
		expect(FakeSocket.opened).toBe(2);
		await pass(1);
		expect(FakeSocket.opened).toBe(3);
	});

	it.each(WAKES)('PS3: a waiting retry runs at once when the page is $name', async ({ wake }) => {
		await live();
		replies.push(UNREACHABLE);
		socket().drop();
		await pass(500);
		expect(apiRequest).toHaveBeenCalledTimes(1);
		wake();
		await pass();
		expect(apiRequest).toHaveBeenCalledTimes(2);
		expect(FakeSocket.opened).toBe(2);
		// The retry that was waiting does not run as well.
		attach(true);
		await pass(5000);
		expect(apiRequest).toHaveBeenCalledTimes(2);
	});

	it.each(WAKES)(
		'PS3: a silent open socket is replaced after 3 seconds once the page is $name',
		async ({ wake }) => {
			const { link } = await live();
			const first = socket();
			wake();
			expect(first.messages()).toEqual([{ type: 'ping' }]);
			await pass(2999);
			expect(FakeSocket.opened).toBe(1);
			await pass(1);
			expect(first.readyState).toBe(3);
			expect(FakeSocket.opened).toBe(2);
			expect(link.connection.kind).toBe('reconnecting');
			attach(true);
			await pass(10_000);
			expect(FakeSocket.opened).toBe(2);
			expect(link.connection.kind).toBe('live');
		}
	);

	it.each([
		{ name: 'pong', frame: '{"type":"pong"}' },
		{ name: 'picture', frame: new Uint8Array([1, 2, 3]) },
		{ name: 'message from the machine', frame: '{"type":"stalled"}' },
		{ name: 'attached reply', frame: '{"type":"attached","resumed":true}' }
	])('PS3: an open socket that answers with a $name is kept', async ({ frame }) => {
		await live();
		window.dispatchEvent(new Event('online'));
		await pass(2000);
		socket().receive(frame);
		await pass(10_000);
		expect(FakeSocket.opened).toBe(1);
		expect(apiRequest).not.toHaveBeenCalled();
	});

	it('PS3: a pong is the link’s own, never passed to the page', async () => {
		const { heard } = await live();
		socket().receive('{"type":"pong"}');
		expect(heard.text).not.toHaveBeenCalled();
	});

	it('PS3: a socket found closed is replaced at once, without a ping', async () => {
		await live();
		const first = socket();
		first.readyState = 3;
		window.dispatchEvent(new Event('online'));
		await pass();
		expect(FakeSocket.opened).toBe(2);
		// Its close event, delivered late, changes nothing.
		first.drop();
		await pass(5000);
		expect(FakeSocket.opened).toBe(2);
	});

	it('PS3: several signs at once send one ping, and never two reattaches', async () => {
		await live();
		for (const { wake } of WAKES) wake();
		expect(socket().messages()).toEqual([{ type: 'ping' }]);
		let answer: (reply: ApiResult<unknown>) => void = () => undefined;
		replies.push(
			new Promise((resolve) => {
				answer = resolve;
			})
		);
		await pass(3000);
		for (const { wake } of WAKES) wake();
		await pass(5000);
		expect(apiRequest).toHaveBeenCalledTimes(1);
		answer(ISSUED);
		await pass();
		expect(FakeSocket.opened).toBe(2);
	});

	it('PS3: a page shown normally, a moved session and a page that left do nothing', async () => {
		const { link } = await live();
		window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));
		expect(socket().messages()).toEqual([]);
		socket().closedByServer(4001);
		expect(link.connection.kind).toBe('moved');
		for (const { wake } of WAKES) wake();
		await pass(5000);
		expect(apiRequest).not.toHaveBeenCalled();

		const gone = await live();
		const last = socket();
		gone.link.detach();
		for (const { wake } of WAKES) wake();
		await pass(5000);
		expect(last.messages()).toEqual([]);
		expect(apiRequest).not.toHaveBeenCalled();
	});

	it('PS3: a reattach still out when a new session starts never replaces it', async () => {
		const { link } = await live();
		let answer: (reply: ApiResult<unknown>) => void = () => undefined;
		replies.push(
			new Promise((resolve) => {
				answer = resolve;
			}),
			{ ok: true, data: { sessionId: MACHINE_ID, browserTicket: 'new' } }
		);
		socket().drop();
		await link.start(DESKTOP, 'control');
		expect(socket().url).toContain(MACHINE_ID);
		answer(ISSUED);
		await pass(5000);
		expect(socket().url).toContain(MACHINE_ID);
		expect(FakeSocket.opened).toBe(2);
	});
});

describe('a reload (SPEC-PHONE-SESSIONS A4)', () => {
	it('PS4: a failed first request keeps the session and tries again', async () => {
		save();
		const { link, heard } = newLink();
		replies.push(UNREACHABLE);
		expect(await link.resume()).toBe('control');
		expect(link.connection.kind).toBe('reconnecting');
		expect(sessionStorage.getItem(KEY)).not.toBeNull();
		await pass(2000);
		attach(true);
		expect(link.connection).toEqual({ kind: 'live', ready: true, sinceMs: 5 });
		expect(heard.ended).not.toHaveBeenCalled();
	});

	it('PS4: a failed first request to take a session back tries again', async () => {
		const { link } = await live();
		socket().closedByServer(4001);
		replies.push(UNREACHABLE);
		await link.takeBack();
		expect(link.connection.kind).toBe('reconnecting');
		await pass(2000);
		attach(true);
		expect(link.connection.kind).toBe('live');
	});

	it.each([
		{ kind: 'desktop', giveUpMs: 14 * 60_000 },
		{ kind: 'terminal', giveUpMs: 55_000 }
	] as const)('PS4: a $kind gives up a little before the server does', async (expected) => {
		const { kind, giveUpMs } = expected;
		sessionStorage.setItem(
			`bmuster.${kind}.${MACHINE_ID}`,
			JSON.stringify({ sessionId: SESSION_ID, tag: 'x', sinceMs: 5 })
		);
		vi.mocked(apiRequest).mockResolvedValue(UNREACHABLE);
		const { link, heard } = newLink(kind);
		await link.resume();
		await pass(giveUpMs - 2000);
		expect(link.connection.kind).toBe('reconnecting');
		await pass(4000);
		expect(link.connection).toEqual({
			kind: 'ended',
			message: 'Lost the connection to the server.'
		});
		expect(heard.ended).toHaveBeenCalledOnce();
		expect(sessionStorage.getItem(`bmuster.${kind}.${MACHINE_ID}`)).toBeNull();
	});

	it('PS4: signed out is final: the server has ended the session, so nothing is retried', async () => {
		save();
		const { link } = newLink();
		replies.push({ ok: false, message: 'Sign in first.', status: 401 });
		await link.resume();
		expect(link.connection).toEqual({ kind: 'ended', message: 'Sign in first.' });
		await pass(5000);
		expect(apiRequest).toHaveBeenCalledTimes(1);
	});
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { FakeEventSource } from '#tests/helpers/fake-event-source.ts';
import { FakeSocket } from '#tests/helpers/fake-socket.ts';
import { TEST_MACHINE } from '#tests/helpers/machines.ts';
import '#lib/ui/design-tokens.css';
import GuestPage from '../../../../s/[token]/guest-page.svelte';
import {
	batch,
	CONTROL,
	open,
	openPopOut,
	posted,
	renderTab,
	sentTypes,
	SESSION,
	stubDesktopServer
} from './desktop-test-harness.ts';

// SPEC-PHONE-SESSIONS PS5: which display a session opens on. The rest of the session is
// tested through the tab in desktop.svelte.test.ts.

const KEY = `bmuster.desktop.display.${TEST_MACHINE.id}`;
const LIST = [
	{ id: 'L', name: 'Left', x: 0, y: 0, width: 256, height: 128, scale: 1, primary: true },
	{ id: 'R', name: 'Right', x: 256, y: 0, width: 128, height: 64, scale: 1, primary: false }
];
const TWO = { type: 'displays', list: LIST, current: 'L', allScreens: true };

let address = '';

beforeEach(async () => {
	vi.stubGlobal('EventSource', FakeEventSource);
	address = window.location.href;
	await stubDesktopServer();
});

afterEach(() => {
	history.replaceState(history.state, '', address);
	sessionStorage.clear();
	localStorage.removeItem(KEY);
});

function picks(socket: FakeSocket): unknown[] {
	return socket
		.messages()
		.filter(
			(message) =>
				typeof message === 'object' &&
				message !== null &&
				'type' in message &&
				message.type === 'select-display'
		);
}

function joined(socket: FakeSocket, displays: object): void {
	socket.receive(JSON.stringify({ type: 'attached', resumed: false }));
	socket.receive(JSON.stringify({ type: 'ready' }));
	socket.receive(JSON.stringify(displays));
}

/** The socket that replaced `old`. */
async function nextSocket(old: FakeSocket | undefined): Promise<FakeSocket> {
	await expect.poll(() => FakeSocket.last !== old, { timeout: 5000 }).toBe(true);
	const socket = FakeSocket.last;
	if (socket === undefined) throw new Error('no socket');
	return socket;
}

/** The server hands out a ticket for the running session. */
function stubTickets(ticket: string): void {
	vi.stubGlobal(
		'fetch',
		vi.fn(() => Promise.resolve(Response.json({ kind: 'issued', browserTicket: ticket })))
	);
}

describe('a machine whose agent has no sharp tiles', () => {
	it('S11: offers them, and carries on with the whole picture when the agent does not answer', async () => {
		const { screen, socket } = await open(CONTROL, 'Connect');
		expect(socket.messages()).toContainEqual(
			expect.objectContaining({ type: 'hello', detailTiles: true })
		);
		socket.receive(batch(1, 1 | 4, [{ x: 0, y: 0, rgb: [1, 2, 3] }]));
		await expect.poll(() => socket.messages()).toContainEqual({ type: 'ack', seq: 1 });
		await screen.getByRole('button', { name: 'Zoom', exact: true }).click();
		await screen.getByRole('button', { name: 'Zoom in' }).click();
		// Longer than a zoom takes to settle.
		await new Promise((done) => {
			setTimeout(done, 300);
		});
		expect(sentTypes(socket)).not.toContain('detail-view');
	});
});

describe('the display a session opens on', () => {
	it('PS5: a pick is remembered; what the machine shows by itself is not', async () => {
		const { screen, socket } = await open(CONTROL, 'Connect');
		socket.receive(JSON.stringify(TWO));
		socket.receive(JSON.stringify({ ...TWO, current: 'R' }));
		expect(localStorage.getItem(KEY)).toBeNull();
		await screen.getByRole('button', { name: 'Displays' }).click();
		await screen.getByRole('button', { name: 'All screens' }).click();
		expect(localStorage.getItem(KEY)).toBe('all');
	});

	it('PS5: a new session picks the remembered display once, from the first list with displays in it', async () => {
		localStorage.setItem(KEY, 'R');
		await renderTab(CONTROL);
		await page.getByRole('button', { name: 'Connect' }).click();
		const socket = await nextSocket(undefined);
		joined(socket, { ...TWO, list: [], current: '' });
		expect(picks(socket)).toEqual([]);
		socket.receive(JSON.stringify(TWO));
		expect(picks(socket)).toEqual([{ type: 'select-display', display: 'R' }]);
		socket.receive(JSON.stringify({ ...TWO, current: 'R' }));
		socket.receive(JSON.stringify(TWO));
		expect(picks(socket)).toHaveLength(1);
	});

	it('PS5: a display the machine no longer has is ignored, and stays remembered', async () => {
		localStorage.setItem(KEY, 'gone');
		await renderTab(CONTROL);
		await page.getByRole('button', { name: 'Connect' }).click();
		const socket = await nextSocket(undefined);
		joined(socket, TWO);
		expect(picks(socket)).toEqual([]);
		expect(localStorage.getItem(KEY)).toBe('gone');
	});

	it('PS5: changing the mode comes back to the same display', async () => {
		localStorage.setItem(KEY, 'R');
		await renderTab(CONTROL);
		await page.getByRole('button', { name: 'Watch only' }).click();
		const first = await nextSocket(undefined);
		joined(first, TWO);
		expect(picks(first)).toHaveLength(1);
		await page.getByRole('button', { name: 'Take control' }).click();
		await expect.poll(() => posted.at(-1)).toEqual({ kind: 'desktop', mode: 'control' });
		const second = await nextSocket(first);
		joined(second, TWO);
		expect(picks(second)).toEqual([{ type: 'select-display', display: 'R' }]);
	});

	it('PS5: a reload and a dropped connection keep what the session shows', async () => {
		localStorage.setItem(KEY, 'R');
		sessionStorage.setItem(
			`bmuster.desktop.${TEST_MACHINE.id}`,
			JSON.stringify({ sessionId: SESSION, tag: 'control', sinceMs: Date.now() })
		);
		stubTickets('t-2');
		await renderTab(CONTROL);
		const first = await nextSocket(undefined);
		joined(first, TWO);
		expect(picks(first)).toEqual([]);
		first.drop();
		const second = await nextSocket(first);
		joined(second, TWO);
		expect(picks(second)).toEqual([]);
	});

	it('PS5: the pop-out window keeps what the session it took over shows', async () => {
		localStorage.setItem(KEY, 'R');
		history.replaceState(
			history.state,
			'',
			`${window.location.pathname}?sessionId=${SESSION}&mode=control&since=1794000000000`
		);
		stubTickets('moved-here');
		const { socket } = await openPopOut(CONTROL);
		socket.receive(JSON.stringify(TWO));
		expect(picks(socket)).toEqual([]);
	});

	it('PS5: a share link guest gets no remembered display and leaves none behind', async () => {
		const keys = () => Object.keys(localStorage).filter((key) => key.includes('desktop.display'));
		for (const id of ['share-link', TEST_MACHINE.id, '']) {
			localStorage.setItem(`bmuster.desktop.display.${id}`, 'R');
		}
		await render(GuestPage, {
			token: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ',
			guest: {
				machineName: 'FRONT-DESK',
				osFamily: 'windows',
				agentVersion: '0.5.5',
				recipient: 'Dave',
				sharedByName: 'Jack Brumley',
				permissions: ['desktop-view', 'desktop-control'],
				expiresIso: new Date(Date.now() + 30 * 60_000).toISOString()
			},
			connected: true,
			loadedAtMs: Date.now()
		});
		await page.getByRole('textbox', { name: 'Your name' }).fill('Dave');
		await page.getByRole('button', { name: 'Control the screen' }).click();
		const socket = await nextSocket(undefined);
		joined(socket, TWO);
		expect(picks(socket)).toEqual([]);
		for (const key of keys()) localStorage.removeItem(key);
		await page.getByRole('button', { name: 'Displays' }).click();
		await page.getByRole('button', { name: 'Right' }).click();
		expect(picks(socket)).toEqual([{ type: 'select-display', display: 'R' }]);
		expect(keys()).toEqual([]);
	});
});

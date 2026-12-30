import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent, type Locator } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { Grant } from '#lib/domain/access/access.ts';
import type { ClipboardOffer } from '#lib/domain/session-files/session-files.ts';
import ConfirmDialog from '#lib/ui/confirm-dialog.svelte';
import ToastHost from '#lib/ui/toast-host.svelte';
import { showToast, toasts } from '#lib/ui/toast.svelte.ts';
import { FakeEventSource } from '#tests/helpers/fake-event-source.ts';
import { FakeSocket } from '#tests/helpers/fake-socket.ts';
import { TEST_MACHINE } from '#tests/helpers/machines.ts';
import '#lib/ui/design-tokens.css';
import GuestPage from '../../../../s/[token]/guest-page.svelte';
import { batch, detailPart, CONTROL, renderTab, sentTypes } from './desktop-test-harness.ts';
import { PHONE_QUERY } from './pop-out.ts';
import { CHROME_ACTIONS, FILE_ACTIONS, type ChromeAction } from './session-actions.ts';
import DesktopWindow from './window/+page@.svelte';

// SPEC-DESKTOP 23 (DP1–DP3, DP5–DP8): every desktop view offers the same session features.
// SPEC-DESKTOP-FLOATING FB2, FB6, FB8, FB9: the floating bar, collapsed and expanded, and the sheet.
// A new ChromeAction must be added to ON_BAR and IN_SHEET below, or this file stops compiling.

const SESSION = '66666666-6666-4666-8666-666666666666';
const MACHINE = { ...TEST_MACHINE, osFamily: 'windows' as const, agentVersion: '0.5.5' };
const FILES: Grant[] = [...CONTROL, { permission: 'files', consent: 'unattended' }];
const OFFER: ClipboardOffer = {
	kind: 'offer',
	offerId: '0123456789abcdef0123456789abcdef',
	items: [
		{ name: 'report.pdf', kind: 'file', size: 10 },
		{ name: 'Photos', kind: 'folder', size: 0 }
	],
	count: 2,
	totalBytes: 10
};
const WAITING = '2 files copied on the machine';
const TWO_DISPLAYS = {
	type: 'displays',
	list: [
		{ id: 'A', name: 'Left', x: 0, y: 0, width: 200, height: 100, scale: 1, primary: true },
		{ id: 'B', name: 'Right', x: 200, y: 0, width: 200, height: 100, scale: 1, primary: false }
	],
	current: 'A'
};

let address = '';

beforeEach(async () => {
	vi.stubGlobal('EventSource', FakeEventSource);
	await page.viewport(1280, 900);
	sessionStorage.clear();
	localStorage.clear();
	toasts.list = [];
	address = window.location.href;
	FakeSocket.last = undefined;
	vi.stubGlobal('WebSocket', FakeSocket);
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string) => {
			if (url.includes('/session-files/offer')) return Promise.resolve(Response.json(OFFER));
			if (url.includes('/session-files/transfers')) {
				return Promise.resolve(Response.json({ transfers: [] }));
			}
			if (url.endsWith('/browser-ticket')) {
				return Promise.resolve(Response.json({ kind: 'issued', browserTicket: 't-1' }));
			}
			return Promise.resolve(Response.json({ sessionId: SESSION, browserTicket: 't-1' }));
		})
	);
});

afterEach(async () => {
	history.replaceState(history.state, '', address);
	sessionStorage.clear();
	localStorage.clear();
	if (document.fullscreenElement !== null) await document.exitFullscreen();
});

/**
 * A touch device: a phone, or a tablet wider than the phone layout. A tablet's sizes are the
 * viewport's; a phone stays a phone in full screen, where the test browser grows to the
 * whole headless screen.
 */
function touchDevice(kind: 'phone' | 'tablet'): void {
	const real = window.matchMedia.bind(window);
	vi.stubGlobal('matchMedia', (query: string): MediaQueryList => {
		if (query === PHONE_QUERY) return real(kind === 'phone' ? 'all' : 'not all');
		if (kind === 'phone') return real(query.includes('pointer: coarse') ? 'all' : query);
		return real(query.replaceAll('(pointer: coarse)', '(min-width: 0px)'));
	});
}

/** Plays the server's side of a session that just opened: two displays, a picture, a copy. */
async function serve(): Promise<FakeSocket> {
	await expect.poll(() => FakeSocket.last?.url ?? '').toContain('ticket=t-1');
	const socket = FakeSocket.last;
	if (socket === undefined) throw new Error('no socket');
	socket.receive(JSON.stringify({ type: 'attached', resumed: false }));
	socket.receive(JSON.stringify({ type: 'ready' }));
	socket.receive(JSON.stringify(TWO_DISPLAYS));
	socket.receive(batch(1, 1 | 4, [{ x: 0, y: 0, rgb: [1, 2, 3] }]));
	socket.receive(JSON.stringify({ type: 'clipboard-changed', text: 'copied on the machine' }));
	return socket;
}

function stage(): Locator {
	return page.getByRole('application', { name: `Screen of ${MACHINE.name}` });
}

async function openTab(grants: Grant[] = FILES): Promise<FakeSocket> {
	await renderTab(grants, MACHINE);
	await page.getByRole('button', { name: 'Connect' }).click();
	return serve();
}

async function goFullScreen(): Promise<void> {
	await page.getByRole('button', { name: 'Full screen', exact: true }).click();
	await expect.poll(() => document.fullscreenElement !== null).toBe(true);
}

/** The window the tab popped out, joining the running session. */
async function openWindow(): Promise<FakeSocket> {
	history.replaceState(
		history.state,
		'',
		`${window.location.pathname}?sessionId=${SESSION}&mode=control&since=1794000000000`
	);
	await render(DesktopWindow, {
		form: undefined,
		params: { id: MACHINE.id },
		data: { signedIn: true, now: Date.now(), machine: MACHINE, grants: FILES }
	});
	return serve();
}

async function openGuest(): Promise<FakeSocket> {
	await render(GuestPage, {
		token: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ',
		guest: {
			machineName: MACHINE.name,
			osFamily: 'windows',
			agentVersion: MACHINE.agentVersion,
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
	return serve();
}

/** Expands the floating bar when it shows as the round button (FB5); in the page, nothing. */
async function expandBar(): Promise<void> {
	const collapsed = page.getByRole('button', { name: /^Session controls/ });
	if (collapsed.query() !== null && button('Collapse the controls').query() === null) {
		await collapsed.click();
	}
	await expect.element(button('Collapse the controls')).toBeVisible();
}

async function toggles(name: string, opens: Locator, reveal: () => Promise<void>): Promise<void> {
	await reveal();
	await page.getByRole('button', { name, exact: true }).click();
	await expect.element(opens).toBeVisible();
	await reveal();
	await page.getByRole('button', { name, exact: true }).click();
	await expect.element(opens).not.toBeInTheDocument();
}

type Finder = {
	/** The action is there and does what it says. */
	reach: (reveal: () => Promise<void>) => Promise<void>;
	/** The action is nowhere to be seen. */
	absent: () => Promise<void>;
};

function button(name: string | RegExp): Locator {
	return page.getByRole('button', { name, exact: typeof name === 'string' });
}

function shownButton(name: string | RegExp): Finder {
	return {
		reach: async (reveal) => {
			await reveal();
			await expect.element(button(name)).toBeVisible();
		},
		absent: () => expect.element(button(name)).not.toBeInTheDocument()
	};
}

function panelToggle(name: string, opens: Locator): Finder {
	return {
		reach: (reveal) => toggles(name, opens, reveal),
		absent: () => expect.element(button(name)).not.toBeInTheDocument()
	};
}

/** Where each action is on the tab's bar, and on the floating bar of full screen and the pop-out. */
const ON_BAR: Record<ChromeAction, Finder> = {
	mode: shownButton(/^Switch to view only/),
	keys: {
		reach: async (reveal) => {
			await reveal();
			await button('Keys').click();
			await expect.element(button(/^Ctrl\+Alt\+Del/)).toBeVisible();
			await reveal();
			await button('Keys').click();
		},
		absent: () => expect.element(button('Keys')).not.toBeInTheDocument()
	},
	clipboard: panelToggle('Clipboard', page.getByRole('region', { name: 'Clipboard' })),
	upload: shownButton('Upload files'),
	download: shownButton('Download 2 files (zip)'),
	transfers: panelToggle('Transfers', page.getByRole('region', { name: 'Transfers' })),
	settings: panelToggle('Picture settings', page.getByRole('region', { name: 'Picture' })),
	display: panelToggle('Displays', page.getByRole('group', { name: 'Display' })),
	zoom: panelToggle('Zoom', page.getByRole('group', { name: 'Viewer zoom' })),
	disconnect: shownButton('Disconnect')
};

/** The controls button's sheet, opened on `tab`. */
async function sheetTab(tab: string): Promise<Locator> {
	const sheet = page.getByRole('group', { name: 'Session options' });
	if (sheet.query() === null) {
		await page.getByRole('button', { name: /^Session controls/ }).click();
	}
	await sheet.getByRole('tab', { name: tab }).click();
	return sheet;
}

function inTab(
	tab: string,
	find: (sheet: Locator) => Locator,
	then?: (sheet: Locator) => Promise<void>
): Finder {
	return {
		reach: async () => {
			const sheet = await sheetTab(tab);
			await expect.element(find(sheet)).toBeVisible();
			await then?.(sheet);
		},
		absent: async () => {
			const sheet = await sheetTab('Session');
			await expect.element(find(sheet)).not.toBeInTheDocument();
		}
	};
}

/** Where each action is in the touch layouts: a tab of the controls button's sheet. */
const IN_SHEET: Record<ChromeAction, Finder> = {
	mode: inTab('Session', (sheet) => sheet.getByRole('button', { name: 'Switch to view only' })),
	keys: inTab('Keys', (sheet) => sheet.getByRole('button', { name: /^Ctrl\+Alt\+Del/ })),
	clipboard: inTab('Clipboard', (sheet) => sheet.getByRole('region', { name: 'Clipboard' })),
	upload: inTab('Session', (sheet) => sheet.getByRole('button', { name: 'Upload files' })),
	download: inTab('Session', (sheet) =>
		sheet.getByRole('button', { name: 'Download 2 files (zip)' })
	),
	transfers: inTab(
		'Session',
		(sheet) => sheet.getByRole('button', { name: 'Transfers', exact: true }),
		async (sheet) => {
			await sheet.getByRole('button', { name: 'Transfers', exact: true }).click();
			await expect.element(sheet.getByRole('region', { name: 'Transfers' })).toBeVisible();
		}
	),
	settings: inTab('Picture', (sheet) => sheet.getByRole('region', { name: 'Picture' })),
	zoom: inTab('Picture', (sheet) => sheet.getByRole('button', { name: 'Zoom in' })),
	display: inTab('Screen', (sheet) => sheet.getByRole('button', { name: 'Right' })),
	disconnect: inTab('Session', (sheet) => sheet.getByRole('button', { name: 'Disconnect' }))
};

function noReveal(): Promise<void> {
	return Promise.resolve();
}

/** Every action is there; the files-waiting notice shows, and once put away Download stays. */
async function offersEverything(
	where: Record<ChromeAction, Finder>,
	reveal: () => Promise<void>,
	afterPutAway: () => Promise<void>
): Promise<void> {
	const notice = page.getByRole('status').filter({ hasText: WAITING });
	await expect.element(notice, { timeout: 5000 }).toBeVisible();
	await expect.element(notice.getByRole('button', { name: 'Download', exact: true })).toBeVisible();
	for (const action of CHROME_ACTIONS) {
		await where[action].reach(reveal);
	}
	if (page.getByRole('group', { name: 'Session options' }).query() !== null) {
		await userEvent.keyboard('{Escape}');
	}
	await notice.getByRole('button', { name: 'Put away' }).click();
	await expect.element(notice).not.toBeInTheDocument();
	await afterPutAway();
}

/**
 * FB9: Download stays on the bar; collapsed, the button carries the badge (FB6), and
 * expanded again from it the bar has every action.
 */
async function bothForms(): Promise<void> {
	await expandBar();
	await expect.element(button('Download 2 files (zip)')).toBeVisible();
	await button('Collapse the controls').click();
	await badgeOnButton();
	for (const action of CHROME_ACTIONS) {
		await ON_BAR[action].reach(expandBar);
	}
}

/** FB8: on a touch screen the bar's Keys panel adds the phone keys and the touch input choice. */
async function touchKeysOnBar(): Promise<void> {
	await expandBar();
	await button('Keys').click();
	await expect.element(button('Show the keyboard')).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Tap to click' })).toBeVisible();
	await button('Keys').click();
}

async function badgeOnButton(): Promise<void> {
	await expect
		.element(page.getByRole('button', { name: /^Session controls/ }))
		.toHaveAccessibleName('Session controls, 2 files copied on the machine');
}

// Each of these opens every control of a view in turn: about 4 seconds alone, several times that
// while the agent compiles beside it. The limit is for a hang, not for a busy computer.
const WHOLE_VIEW = { timeout: 60_000 };

describe('every desktop view offers the same features', WHOLE_VIEW, () => {
	it('V1 display picker opens on demand and closes on Escape or selection', async () => {
		const socket = await openTab();
		const picker = page.getByRole('group', { name: 'Display' });
		await expect.element(picker).not.toBeInTheDocument();
		await button('Displays').click();
		await expect
			.element(picker.getByRole('button', { name: 'Left' }))
			.toHaveAttribute('aria-pressed', 'true');
		await userEvent.keyboard('{Escape}');
		await expect.element(picker).not.toBeInTheDocument();
		await expect.element(button('Displays')).toHaveFocus();
		await button('Displays').click();
		await picker.getByRole('button', { name: 'Right' }).click();
		await expect.element(picker).not.toBeInTheDocument();
		expect(socket.messages()).toContainEqual({ type: 'select-display', display: 'B' });
	});

	it('V7 session panels close when the viewer clicks away', async () => {
		await openTab();
		for (const [tool, role, label] of [
			['Picture settings', 'region', 'Picture'],
			['Clipboard', 'region', 'Clipboard'],
			['Keys', 'group', 'Keys'],
			['Transfers', 'region', 'Transfers']
		] as const) {
			await button(tool).click();
			const panel = page.getByRole(role, { name: label, exact: true });
			await expect.element(panel).toBeVisible();
			await stage().click();
			await expect.element(panel).not.toBeInTheDocument();
		}
	});

	it('V2 viewer zoom handles pinch wheel locally and forwards ordinary scrolling', async () => {
		const socket = await openTab();
		await expect.poll(() => socket.messages()).toContainEqual({ type: 'ack', seq: 1 });
		const surface = stage().element();
		const bounds = surface.getBoundingClientRect();
		const point = { clientX: bounds.x + bounds.width / 2, clientY: bounds.y + bounds.height / 2 };
		surface.dispatchEvent(
			new WheelEvent('wheel', { ...point, deltaY: -180, ctrlKey: true, cancelable: true })
		);
		await expect
			.poll(() => surface.querySelector('canvas')?.style.transform ?? '')
			.toContain('scale(');
		expect(
			socket
				.messages()
				.filter(
					(message) =>
						typeof message === 'object' &&
						message !== null &&
						'type' in message &&
						message.type === 'wheel'
				)
		).toEqual([]);
		surface.dispatchEvent(new WheelEvent('wheel', { ...point, deltaY: 12, cancelable: true }));
		expect(socket.messages()).toContainEqual({ type: 'wheel', dx: 0, dy: 12, mode: 'pixel' });
		await button('Zoom').click();
		await button('Reset zoom to Fit').click();
		await expect.poll(() => surface.querySelector('canvas')?.style.transform).toBe('');
	});

	it('V3 pointer edge pan works beside a letterbox with Zoom open and preserves a held button', async () => {
		const socket = await openTab();
		await expect.poll(() => socket.messages()).toContainEqual({ type: 'ack', seq: 1 });
		socket.receive(batch(2, 1 | 4, [{ x: 0, y: 0, rgb: [1, 2, 3] }], { width: 512, height: 64 }));
		await expect.poll(() => socket.messages()).toContainEqual({ type: 'ack', seq: 2 });
		await goFullScreen();
		await button('Zoom').click();
		await button('Zoom in').click();
		await expect.element(page.getByRole('group', { name: 'Viewer zoom' })).toBeVisible();
		const surface = stage().element();
		const box = surface.getBoundingClientRect();
		const canvas = surface.querySelector('canvas');
		const start = canvas?.style.transform;
		surface.dispatchEvent(
			new PointerEvent('pointermove', {
				pointerType: 'mouse',
				buttons: 1,
				clientX: box.right - 4,
				clientY: box.top + 4
			})
		);
		await expect.poll(() => canvas?.style.transform).not.toBe(start);
		expect(socket.messages()).toContainEqual(
			expect.objectContaining({ type: 'pointer', buttons: 1 })
		);
		surface.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
		const stopped = canvas?.style.transform;
		await new Promise<void>((resolve) => {
			requestAnimationFrame(() => {
				requestAnimationFrame(() => {
					resolve();
				});
			});
		});
		expect(canvas?.style.transform).toBe(stopped);
	});

	/** The sharp tiles' canvas on the stage, and the colour drawn `left`, `top` CSS pixels from its middle. */
	function detailCanvas() {
		const canvas = stage().element().querySelector<HTMLCanvasElement>('canvas.detail');
		if (canvas === null) throw new Error('no detail canvas');
		return {
			colour: (left: number, top: number) => {
				const density = canvas.width / canvas.clientWidth;
				const x = Math.round(canvas.width / 2 + left * density);
				const y = Math.round(canvas.height / 2 + top * density);
				return [...(canvas.getContext('2d')?.getImageData(x, y, 1, 1).data ?? [])];
			}
		};
	}

	/** Zoomed in at the middle of a 256×128 picture, with a 512×256 grid begun. */
	async function zoomedIn(socket: FakeSocket): Promise<void> {
		await expect.poll(() => socket.messages()).toContainEqual({ type: 'ack', seq: 1 });
		socket.receive(JSON.stringify({ ...TWO_DISPLAYS, viewportGeneration: 8 }));
		await button('Zoom').click();
		await button('Zoom in').click();
		await expect
			.poll(() => socket.messages())
			.toContainEqual(expect.objectContaining({ type: 'detail-view', generation: 8 }));
		socket.receive(
			JSON.stringify({ type: 'detail-grid', generation: 8, grid: 1, width: 512, height: 256 })
		);
	}

	const GRID = { width: 512, height: 256 };
	const RED: [number, number, number] = [200, 10, 10];
	const BLUE: [number, number, number] = [10, 10, 200];
	const CLEAR = [0, 0, 0, 0];

	for (const [view, start] of [
		['the tab', openTab],
		[
			'full screen',
			async () => {
				const socket = await openTab();
				// Full screen may be the size the window already was, and the same size greets nobody:
				// a sharper screen makes it a new one. The session greets again, and the agent answers.
				vi.stubGlobal('devicePixelRatio', window.devicePixelRatio + 1);
				await goFullScreen();
				const greetings = () => sentTypes(socket).filter((type) => type === 'hello').length;
				await expect.poll(greetings).toBe(2);
				socket.receive(JSON.stringify(TWO_DISPLAYS));
				socket.receive(batch(1, 1 | 4, [{ x: 0, y: 0, rgb: [1, 2, 3] }]));
				return socket;
			}
		],
		['the pop-out window', openWindow],
		['a guest', openGuest]
	] as const) {
		it(`S6 sharp tiles show as each part arrives, where they belong, at any zoom: ${view}`, async () => {
			await sharpTilesShow(await start());
		});
	}

	async function sharpTilesShow(socket: FakeSocket): Promise<void> {
		await zoomedIn(socket);
		const detail = detailCanvas();
		// The grid's four corners by the middle: x 128 to 384, y 0 to 256.
		socket.receive(detailPart(2, 1, [{ x: 128, y: 0, rgb: RED }], GRID));
		await expect.poll(() => socket.messages()).toContainEqual({ type: 'ack', seq: 2 });
		await expect.poll(() => detail.colour(-10, -10)).toEqual([...RED, 255]);
		// The rest is still the whole picture underneath.
		expect(detail.colour(10, 10)).toEqual(CLEAR);
		socket.receive(detailPart(3, 1, [{ x: 256, y: 128, rgb: BLUE }], GRID));
		await expect.poll(() => detail.colour(10, 10)).toEqual([...BLUE, 255]);
		expect(detail.colour(-10, -10)).toEqual([...RED, 255]);
		expect(detail.colour(10, -10)).toEqual(CLEAR);

		await button('Zoom in').click();
		await expect.poll(() => detail.colour(-10, -10)).toEqual([...RED, 255]);
		expect(detail.colour(10, 10)).toEqual([...BLUE, 255]);
	}

	it('S9 another display clears the sharp tiles, and late tiles of an old grid are not drawn', async () => {
		const socket = await openTab();
		await zoomedIn(socket);
		const detail = detailCanvas();
		socket.receive(detailPart(2, 1, [{ x: 128, y: 0, rgb: RED }], GRID));
		await expect.poll(() => detail.colour(-10, -10)).toEqual([...RED, 255]);
		socket.receive(JSON.stringify({ ...TWO_DISPLAYS, current: 'B', viewportGeneration: 9 }));
		await expect.poll(() => detail.colour(-10, -10)).toEqual(CLEAR);
		socket.receive(detailPart(3, 1, [{ x: 128, y: 0, rgb: RED }], GRID));
		await expect.poll(() => socket.messages()).toContainEqual({ type: 'ack', seq: 3 });
		expect(detail.colour(-10, -10)).toEqual(CLEAR);
	});

	it('S9 a part that does not fit its grid is refused, and the tiles start again', async () => {
		const socket = await openTab();
		await zoomedIn(socket);
		const before = socket.messages().length;
		socket.receive(detailPart(2, 1, [{ x: 64, y: 0, rgb: RED }], GRID));
		await expect.poll(() => socket.messages().slice(before)).toContainEqual({ type: 'keyframe' });
		expect(detailCanvas().colour(-10, -10)).toEqual(CLEAR);
	});

	it('V8 a reconnect clears the previous picture and waits for a fresh keyframe', async () => {
		const socket = await openTab();
		await expect.poll(() => socket.messages()).toContainEqual({ type: 'ack', seq: 1 });
		const surface = stage().element();
		const canvas = surface.querySelector<HTMLCanvasElement>('canvas.screen');
		const pixel = () => canvas?.getContext('2d')?.getImageData(0, 0, 1, 1).data[0];
		expect(pixel()).toBe(1);
		socket.drop();
		await expect.poll(() => FakeSocket.last !== socket, { timeout: 5000 }).toBe(true);
		const next = FakeSocket.last;
		if (next === undefined) throw new Error('no replacement socket');
		next.receive(JSON.stringify({ type: 'attached', resumed: true }));
		next.receive(JSON.stringify({ type: 'ready' }));
		await expect.poll(() => next.messages()).toContainEqual({ type: 'keyframe' });
		expect(pixel()).toBe(0);
		await expect.element(stage()).toHaveAttribute('aria-busy', 'true');

		next.receive(JSON.stringify({ ...TWO_DISPLAYS, viewportGeneration: 8 }));
		next.receive(
			JSON.stringify({
				type: 'stream',
				display: 'A',
				codec: 'jpeg',
				width: 128,
				height: 64,
				scale: 0.64
			})
		);
		next.receive(batch(2, 1 | 4, [{ x: 0, y: 0, rgb: [90, 0, 0] }]));
		await expect.poll(() => next.messages()).toContainEqual({ type: 'ack', seq: 2 });
		expect(pixel()).toBe(0);
		await expect.element(stage()).toHaveAttribute('aria-busy', 'true');
		next.receive(
			batch(3, 1 | 4, [
				{ x: 0, y: 0, rgb: [91, 0, 0] },
				{ x: 64, y: 0, rgb: [92, 0, 0] }
			])
		);
		await expect.poll(() => next.messages()).toContainEqual({ type: 'ack', seq: 3 });
		expect(pixel()).toBe(91);
		await expect.element(stage()).toHaveAttribute('aria-busy', 'false');
	});

	it('DP1, DP3: the tab', async () => {
		await openTab();
		await offersEverything(ON_BAR, noReveal, async () => {
			await expect.element(button('Download 2 files (zip)')).toBeVisible();
		});
	});

	it('DP1, DP3, FB9: full screen with a mouse, on the bar and again after collapsing it', async () => {
		await openTab();
		await goFullScreen();
		await expect.element(button('Collapse the controls')).toBeVisible();
		await offersEverything(ON_BAR, expandBar, bothForms);
	});

	it('DP1, DP3, FB8, FB9: full screen on a tablet: the bar, collapsed at first, with the touch keys', async () => {
		touchDevice('tablet');
		await page.viewport(1024, 768);
		await openTab();
		await goFullScreen();
		await expect.element(page.getByRole('button', { name: /^Session controls/ })).toBeVisible();
		await expect.element(button('Collapse the controls')).not.toBeInTheDocument();
		await offersEverything(ON_BAR, expandBar, bothForms);
		await touchKeysOnBar();
	});

	it('DP1, DP3, FB8: a phone: the button and its sheet, never the bar', async () => {
		touchDevice('phone');
		await page.viewport(375, 667);
		await openTab();
		await expect.poll(() => document.fullscreenElement !== null).toBe(true);
		await offersEverything(IN_SHEET, noReveal, badgeOnButton);
		await expect.element(button('Collapse the controls')).not.toBeInTheDocument();
	});

	it('DP1, DP3, FB9: the pop-out window with a mouse', async () => {
		await page.viewport(900, 600);
		await openWindow();
		await offersEverything(ON_BAR, expandBar, bothForms);
	});

	it('DP1, DP3, FB8, FB9: the pop-out window on a touch screen 900px wide: the bar', async () => {
		touchDevice('tablet');
		await page.viewport(900, 600);
		await openWindow();
		await offersEverything(ON_BAR, expandBar, bothForms);
		await touchKeysOnBar();
	});

	it('DP1, DP3, FB8: a pop-out window narrower than 900px: the sheet', async () => {
		await page.viewport(800, 600);
		await openWindow();
		await offersEverything(IN_SHEET, noReveal, badgeOnButton);
		await expect.element(button('Collapse the controls')).not.toBeInTheDocument();
	});

	it('FB2: the bar holds the handle, the tools, Disconnect, then Leave full screen or Close window', async () => {
		await openTab();
		await goFullScreen();
		const order = (name: string): string[] =>
			[...page.getByRole('group', { name }).element().querySelectorAll('button')].map(
				(element) => element.getAttribute('aria-label') ?? element.textContent.trim()
			);
		await expect.element(page.getByRole('group', { name: 'Full screen controls' })).toBeVisible();
		const fullScreen = order('Full screen controls');
		expect(fullScreen[0]).toBe('Collapse the controls');
		expect(fullScreen.slice(-2)).toEqual(['Disconnect', 'Leave full screen']);
		await document.exitFullscreen();
	});

	it('DP2: a guest with control, in the page and in full screen, without file actions', async () => {
		await openGuest();
		for (const reveal of [noReveal, expandBar]) {
			if (reveal === expandBar) await goFullScreen();
			for (const action of CHROME_ACTIONS) {
				if (FILE_ACTIONS.includes(action)) {
					await ON_BAR[action].absent();
				} else {
					await ON_BAR[action].reach(reveal);
				}
			}
		}
		await expect.element(page.getByText(WAITING)).not.toBeInTheDocument();
	});
});

describe('notices and toasts over the screen', () => {
	it('DP5: a paused picture and a dropped connection show over the screen in full screen', async () => {
		const socket = await openTab();
		await goFullScreen();
		socket.receive(JSON.stringify({ type: 'stalled' }));
		await expect
			.element(stage().getByText('The picture is paused: frames were not getting through.'))
			.toBeVisible();
		socket.drop();
		await expect.element(stage().getByText('Reconnecting to the machine…')).toBeVisible();
	});

	it('DP5: the same notices show over the screen in the pop-out', async () => {
		await page.viewport(900, 600);
		const socket = await openWindow();
		socket.receive(JSON.stringify({ type: 'stalled' }));
		await expect
			.element(stage().getByText('The picture is paused: frames were not getting through.'))
			.toBeVisible();
	});

	it('DP6: a toast shows over the browser full screen', async () => {
		await render(ToastHost);
		await openTab();
		await goFullScreen();
		showToast('Copied from the machine', 'success');
		// A popover opened after full screen is drawn over it.
		await expect
			.poll(() => document.querySelector(':popover-open')?.textContent ?? '')
			.toContain('Copied from the machine');
		expect(document.fullscreenElement).not.toBeNull();
	});

	it('DP7: the pop-out shares the clipboard on focus and remembers the touch input choice', async () => {
		const status = await navigator.permissions.query({ name: 'geolocation' });
		Object.defineProperty(status, 'state', { value: 'granted', configurable: true });
		vi.spyOn(navigator.permissions, 'query').mockResolvedValue(status);
		vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue('from this device');
		touchDevice('tablet');
		await page.viewport(800, 600);
		const socket = await openWindow();
		window.dispatchEvent(new Event('focus'));
		await expect
			.poll(() => socket.messages())
			.toContainEqual({ type: 'clipboard-sync', text: 'from this device' });
		const sheet = await sheetTab('Session');
		await sheet.getByRole('button', { name: 'Tap to click' }).click();
		expect(localStorage.getItem('bmuster.desktop.touchInput')).toBe('touch');
	});
});

describe('the server asks who is there before it opens a screen (SPEC-RECHECK A6)', () => {
	/** The server wants to know who is there until the right password is sent; returns what it was sent. */
	function askWhoIsThere(): string[] {
		const calls: string[] = [];
		let proved = false;
		vi.stubGlobal(
			'fetch',
			vi.fn((url: string, init: RequestInit) => {
				calls.push(url.replace(/^.*\/api\//, ''));
				if (url.endsWith('/account/recheck')) {
					proved = init.body === '{"recheck":{"kind":"password","password":"pass word"}}';
					return Promise.resolve(Response.json({ confirmed: true }));
				}
				return Promise.resolve(
					proved
						? Response.json({ sessionId: SESSION, browserTicket: 't-2' })
						: Response.json(
								{
									message: 'You last signed in more than 12 hours ago.',
									recheck: { ask: 'password', answer: 'first' }
								},
								{ status: 403 }
							)
				);
			})
		);
		return calls;
	}

	/** Switching to view only opens a new session, so it asks; the answer opens it. */
	async function asksAndCarriesOn(
		where: Record<ChromeAction, Finder>,
		press: () => Promise<void>
	): Promise<void> {
		const before = FakeSocket.last;
		const calls = askWhoIsThere();
		await where.mode.reach(noReveal);
		await press();
		const dialog = page.getByRole('dialog', { name: 'Is it still you?' });
		await expect.element(dialog).toBeVisible();
		const box = dialog.getByLabelText('Your password');
		await expect.element(box).toHaveFocus();
		// Really on top, in the browser's full screen too, and big enough to tap.
		for (const control of [box, dialog.getByRole('button', { name: 'Continue' })]) {
			const element = control.element();
			const rect = element.getBoundingClientRect();
			expect(rect.height).toBeGreaterThanOrEqual(40);
			expect(rect.right).toBeLessThanOrEqual(window.innerWidth);
			expect(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)).toBe(
				element
			);
		}
		const sent = before?.messages().length;
		await userEvent.keyboard('pass word');
		await expect.element(box).toHaveValue('pass word');
		// What is typed here never goes to the machine.
		expect(before?.messages().length).toBe(sent);
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => FakeSocket.last?.url ?? '').toContain('ticket=t-2');
		await expect.element(dialog).not.toBeInTheDocument();
		expect(calls.filter((call) => /\/sessions$|recheck$/.test(call))).toEqual([
			`machines/${MACHINE.id}/sessions`,
			'account/recheck',
			`machines/${MACHINE.id}/sessions`
		]);
	}

	const onBar = () => button(/^Switch to view only/).click();
	const inSheet = async () => {
		const sheet = await sheetTab('Session');
		await sheet.getByRole('button', { name: 'Switch to view only' }).click();
	};

	// The console frame shows the dialog for the tab; the pop-out's own frame has one.
	it('RC6: in the tab', async () => {
		await render(ConfirmDialog);
		await openTab();
		await asksAndCarriesOn(ON_BAR, onBar);
	});

	it('RC6: in the browser full screen', async () => {
		await render(ConfirmDialog);
		await openTab();
		await goFullScreen();
		await expandBar();
		await asksAndCarriesOn(ON_BAR, onBar);
		expect(document.fullscreenElement).not.toBeNull();
	});

	it('RC6: in the pop-out window', async () => {
		await openWindow();
		await expandBar();
		await asksAndCarriesOn(ON_BAR, onBar);
	});

	it('RC6: on a phone 360 px wide, filling the screen', async () => {
		await render(ConfirmDialog);
		await page.viewport(360, 740);
		touchDevice('phone');
		vi.spyOn(HTMLElement.prototype, 'requestFullscreen').mockRejectedValue(new Error('none'));
		await openTab();
		await asksAndCarriesOn(IN_SHEET, inSheet);
	});
});

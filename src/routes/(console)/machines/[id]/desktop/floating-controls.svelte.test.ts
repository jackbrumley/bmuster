import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { InputMessage, ViewerMessage } from '#lib/domain/desktop/messages.ts';
import type { DesktopMode } from '#lib/domain/sessions/session.ts';
import '#lib/ui/design-tokens.css';
import { DesktopClipboard } from './clipboard.svelte.ts';
import FloatingControls from './floating-controls.svelte';
import { DEFAULT_POSITION, type FloatingPosition } from './floating-position.ts';
import { availableActions } from './session-actions.ts';
import { NO_COVER, type SheetCover } from './sheet-layout.ts';

// SPEC-DESKTOP-FLOATING F2, F3, F4, F6, FA1, FA4, FA5, FA6, FA7, FA8, FA9, FB10;
// SPEC-PHONE-SESSIONS PS10, PS11, PS12. Remembering the
// button's place is the floating chrome's (FB7, floating-chrome.svelte.test.ts).

const TWO_SCREENS = [
	{ value: 'L', label: 'Left', count: undefined },
	{ value: 'R', label: 'Right', count: undefined }
];

/** The gap between the button and the screen's edge (`--space-3`). */
const EDGE = 12;

beforeEach(async () => {
	await page.viewport(375, 667);
	localStorage.clear();
});

afterEach(() => {
	localStorage.clear();
});

async function setup(
	mode: DesktopMode | undefined,
	displays: readonly { value: string; label: string; count: undefined }[] = [],
	upload?: () => void,
	position: FloatingPosition = DEFAULT_POSITION
) {
	const onmoved = vi.fn();
	const covers: SheetCover[] = [];
	const sent: InputMessage[] = [];
	const backToScreen = vi.fn();
	const onexit = vi.fn();
	const ondisconnect = vi.fn();
	const toAgent: ViewerMessage[] = [];
	const clipboard = new DesktopClipboard((message) => {
		toAgent.push(message);
	});
	const screen = await render(FloatingControls, {
		fab: undefined,
		position,
		onmoved,
		oncover: (cover: SheetCover) => {
			covers.push(cover);
		},
		expand: undefined,
		zoom: { scale: () => 1, step: () => undefined, reset: () => undefined },
		actions: availableActions({
			running: mode !== undefined,
			watchOnly: mode === 'watch',
			canControl: true,
			canSend: upload !== undefined,
			filesWaiting: false,
			transfersOpen: false,
			displays: displays.length
		}),
		status:
			mode === undefined
				? { kind: 'text', text: 'Not connected' }
				: { kind: 'figures', fps: 15, kilobytes: 200, health: 'good' },
		attention: undefined,
		transfers: undefined,
		osFamily: 'windows',
		mode,
		canSwitch: true,
		touchMode: 'trackpad',
		displays,
		display: null,
		settings: { quality: 'auto', scale: 'fit', maxFps: 15 },
		autoLevel: undefined,
		agentVersion: '0.4.17',
		send: (message: InputMessage) => {
			sent.push(message);
		},
		clipboard,
		backToScreen,
		ontouchmode: vi.fn(),
		ondisplay: vi.fn(),
		onsettings: vi.fn(),
		onswitch: vi.fn(),
		exit: 'full-screen',
		onexit,
		ondisconnect,
		files:
			upload === undefined ? undefined : { upload, download: undefined, getCopied: () => undefined }
	});
	// The full-screen element the controls float over.
	screen.container.style.cssText =
		'position: fixed; inset: 0; width: 100vw; height: 100vh; background: black;';
	// Session controls, or Close session controls while the sheet is open.
	const button = screen.getByRole('button', { name: /session controls$/i });
	await expect.element(button).toBeVisible();
	return { screen, sent, toAgent, backToScreen, onexit, ondisconnect, button, onmoved, covers };
}

function pointer(target: Element, type: string, x: number, y: number): void {
	target.dispatchEvent(
		new PointerEvent(type, {
			pointerId: 7,
			pointerType: 'touch',
			isPrimary: true,
			clientX: x,
			clientY: y,
			bubbles: true,
			cancelable: true
		})
	);
}

/** Drags the button with a finger from its centre to (x, y) and lets go. */
function dragTo(fab: Element, x: number, y: number): void {
	const start = fab.getBoundingClientRect();
	pointer(fab, 'pointerdown', start.left + 24, start.top + 24);
	pointer(fab, 'pointermove', x, y);
	pointer(fab, 'pointerup', x, y);
}

describe('the floating controls', () => {
	it('F4, FA8, PS10, PS11: a tap opens the sheet; a second tap or Escape closes it, a tap outside does not', async () => {
		const { screen, button } = await setup('control');
		const sheet = screen.getByRole('group', { name: 'Session options' });
		await expect.element(sheet).not.toBeInTheDocument();
		await button.click();
		await expect.element(sheet).toBeVisible();
		await expect.element(button).toHaveAttribute('aria-expanded', 'true');
		await button.click();
		await expect.element(sheet).not.toBeInTheDocument();

		await button.click();
		await expect.element(sheet).toBeVisible();
		// Nothing lies over the screen beside the sheet: the tap goes to what is behind, and the sheet stays.
		const behind = document.elementFromPoint(100, 100);
		expect(behind).toBe(screen.container);
		await userEvent.click(screen.container, { position: { x: 100, y: 100 } });
		await expect.element(sheet).toBeVisible();

		await sheet.getByRole('tab', { name: 'Session' }).click();
		await userEvent.keyboard('{Escape}');
		await expect.element(sheet).not.toBeInTheDocument();
		await expect.element(button).toHaveFocus();
	});

	it('F2: a drag moves the button, snaps it to the nearest edge, and says so', async () => {
		const { screen, button, onmoved } = await setup('control');
		const start = button.element().getBoundingClientRect();
		expect(start.right).toBeCloseTo(375 - EDGE, 0);

		const fab = button.element();
		pointer(fab, 'pointerdown', start.left + 24, start.top + 24);
		pointer(fab, 'pointermove', start.left + 20, start.top + 26);
		pointer(fab, 'pointermove', 120, 160);
		await expect.poll(() => fab.getBoundingClientRect().left).toBeCloseTo(120 - 24, 0);
		pointer(fab, 'pointermove', 100, 136);
		pointer(fab, 'pointerup', 100, 136);

		await expect.poll(() => fab.getBoundingClientRect().left).toBeCloseTo(EDGE, 0);
		expect(fab.getBoundingClientRect().top).toBeCloseTo(136 - 24, 0);
		// A drag is not a tap: the sheet stays closed.
		await expect
			.element(screen.getByRole('group', { name: 'Session options' }))
			.not.toBeInTheDocument();
		expect(onmoved).toHaveBeenCalledOnce();
	});

	it('FA1: a drag to the top lands the button on the top edge', async () => {
		const { button, onmoved } = await setup('control');
		const fab = button.element();
		dragTo(fab, 200, 30);
		await expect.poll(() => fab.getBoundingClientRect().top).toBeCloseTo(EDGE, 0);
		expect(fab.getBoundingClientRect().left).toBeCloseTo(200 - 24, 0);
		expect(onmoved).toHaveBeenCalledOnce();
	});

	it('F2: a press that barely moves is still a tap', async () => {
		const { screen, button } = await setup('control');
		const fab = button.element();
		const at = fab.getBoundingClientRect();
		pointer(fab, 'pointerdown', at.left + 24, at.top + 24);
		pointer(fab, 'pointermove', at.left + 27, at.top + 27);
		pointer(fab, 'pointerup', at.left + 27, at.top + 27);
		expect(fab.getBoundingClientRect().left).toBeCloseTo(at.left, 0);
		await button.click();
		await expect.element(screen.getByRole('group', { name: 'Session options' })).toBeVisible();
	});

	it('FB10: the button is white with a dark icon in both themes, with a rim, a shadow and a focus ring', async () => {
		const { button } = await setup('control');
		const fab = button.element();
		/** What a token resolves to here, read through a probe element. */
		function token(name: string, property: 'color' | 'backgroundColor' = 'color'): string {
			const probe = document.createElement('span');
			probe.style[property] = `var(${name})`;
			fab.append(probe);
			const value = getComputedStyle(probe)[property];
			probe.remove();
			return value;
		}
		try {
			for (const theme of ['light', 'dark']) {
				document.documentElement.setAttribute('data-theme', theme);
				const look = getComputedStyle(fab);
				expect(look.backgroundColor).toBe('rgb(255, 255, 255)');
				expect(look.backgroundColor).toBe(token('--floating-button-bg', 'backgroundColor'));
				expect(look.color).toBe(token('--floating-button-fg'));
				expect(look.color).toBe('rgb(22, 29, 20)');
				expect(look.borderTopColor).toBe(token('--floating-button-rim'));
				expect(look.boxShadow).not.toBe('none');
			}
			const resting = getComputedStyle(fab).boxShadow;
			await userEvent.keyboard('{Tab}');
			fab.focus();
			await expect.poll(() => fab.matches(':focus-visible')).toBe(true);
			expect(getComputedStyle(fab).boxShadow).not.toBe(resting);
		} finally {
			document.documentElement.removeAttribute('data-theme');
		}
	});

	it('F3: starts at the place it is given', async () => {
		const { button } = await setup('control', [], undefined, { edge: 'left', at: 0 });
		const at = button.element().getBoundingClientRect();
		expect(at.left).toBeCloseTo(EDGE, 0);
		expect(at.top).toBeCloseTo(EDGE, 0);
		expect(at.width).toBe(48);
		expect(at.height).toBe(48);
	});

	it('FA4, PS12: a bottom sheet on an upright phone, a full-height side panel on its side', async () => {
		const portrait = await setup('control');
		await portrait.button.click();
		const tall = portrait.screen.getByRole('group', { name: 'Session options' });
		await expect.element(tall).toBeVisible();
		const bottom = tall.element().getBoundingClientRect();
		expect(bottom.left).toBe(0);
		expect(bottom.right).toBe(375);
		expect(bottom.bottom).toBe(667);
		expect(bottom.height).toBeLessThanOrEqual(667 * 0.45 + 1);
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375);
		await portrait.screen.unmount();

		await page.viewport(667, 375);
		for (const [stored, side] of [
			[{ edge: 'right', at: 0.5 }, 'right'],
			[{ edge: 'top', at: 0.1 }, 'left']
		] as const) {
			const landscape = await setup('control', [], undefined, stored);
			await landscape.button.click();
			const wide = landscape.screen.getByRole('group', { name: 'Session options' });
			await expect.element(wide).toBeVisible();
			const panel = wide.element().getBoundingClientRect();
			expect(panel.top).toBe(0);
			expect(panel.bottom).toBe(375);
			expect(panel.width).toBeLessThanOrEqual(667 / 2 + 1);
			if (side === 'right') {
				expect(panel.right).toBe(667);
			} else {
				expect(panel.left).toBe(0);
			}
			expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(667);
			await landscape.screen.unmount();
		}
	});

	const PHONES = [
		[360, 780],
		[780, 360]
	] as const;
	const PLACES = [
		{ edge: 'right', at: 0.5 },
		{ edge: 'right', at: 1 },
		{ edge: 'left', at: 0.8 },
		{ edge: 'bottom', at: 0.5 },
		{ edge: 'bottom', at: 0 },
		{ edge: 'top', at: 0.9 }
	] as const;

	// One test each, so a busy machine does not run twelve layouts out of one time limit.
	it.each(
		PHONES.flatMap(([width, height]) => PLACES.map((place) => ({ width, height, ...place })))
	)(
		'PS11: at $width by $height, $edge $at, the button shows an X while the sheet is open, always clear of it, and goes back to its place',
		async ({ width, height, ...position }) => {
			await page.viewport(width, height);
			const { screen, button, onmoved } = await setup('control', [], undefined, position);
			const fab = button.element();
			const rest = fab.getBoundingClientRect();
			expect(fab.querySelector('.tabler-icon-x')).toBeNull();
			await button.click();
			const sheet = screen.getByRole('group', { name: 'Session options' });
			await expect.element(sheet).toBeVisible();
			await expect.element(button).toHaveAccessibleName('Close session controls');
			expect(fab.querySelector('.tabler-icon-x')).not.toBeNull();
			const clear = () => {
				const at = fab.getBoundingClientRect();
				const box = sheet.element().getBoundingClientRect();
				const inside = at.left >= 0 && at.top >= 0 && at.right <= width && at.bottom <= height;
				const apart =
					at.right <= box.left ||
					at.left >= box.right ||
					at.bottom <= box.top ||
					at.top >= box.bottom;
				return inside && apart;
			};
			await expect.poll(clear).toBe(true);
			// The folded typing form is at the top: clear of that too.
			await sheet.getByRole('button', { name: 'Show the keyboard' }).click();
			await expect.poll(clear).toBe(true);
			await button.click();
			await expect.element(sheet).not.toBeInTheDocument();
			await expect.element(button).toHaveAccessibleName('Session controls');
			expect(fab.getBoundingClientRect()).toEqual(rest);
			expect(onmoved).not.toHaveBeenCalled();
		}
	);

	it('PS12: the sheet has square corners at the screen edge and pads its content by the safe areas', async () => {
		const root = document.documentElement;
		const insets = { top: 30, right: 21, bottom: 24, left: 17 };
		for (const [side, size] of Object.entries(insets)) {
			root.style.setProperty(`--safe-${side}`, `${size}px`);
		}
		try {
			const { screen, button, covers } = await setup('control');
			await button.click();
			const sheet = screen.getByRole('group', { name: 'Session options' });
			await expect.element(sheet).toBeVisible();
			const at = sheet.element().getBoundingClientRect();
			expect([at.left, at.right, at.bottom]).toEqual([0, 375, 667]);
			expect(at.height).toBeLessThanOrEqual(667 * 0.45 + 1);
			const look = getComputedStyle(sheet.element().querySelector('.panel') ?? root);
			expect([look.borderBottomLeftRadius, look.borderBottomRightRadius]).toEqual(['0px', '0px']);
			expect(look.borderTopLeftRadius).not.toBe('0px');
			const tabs = sheet.getByRole('tablist').element().getBoundingClientRect();
			expect(tabs.left).toBeGreaterThanOrEqual(insets.left);
			expect(tabs.right).toBeLessThanOrEqual(375 - insets.right);
			const content = sheet.getByRole('tabpanel').element().getBoundingClientRect();
			expect(content.bottom).toBeLessThanOrEqual(667 - insets.bottom);
			expect(covers.at(-1)).toEqual({ kind: 'sheet', edge: 'bottom', size: at.height });
			await sheet.getByRole('button', { name: 'Show the keyboard' }).click();
			await expect.poll(() => sheet.element().getBoundingClientRect().top).toBe(0);
			expect(
				sheet.getByRole('toolbar', { name: 'Keys' }).element().getBoundingClientRect().top
			).toBeGreaterThanOrEqual(insets.top);
			await expect.poll(() => covers.at(-1)).toMatchObject({ kind: 'sheet', edge: 'top' });
			await button.click();
			expect(covers.at(-1)).toEqual(NO_COVER);
			await screen.unmount();

			await page.viewport(667, 375);
			const wide = await setup('control');
			await wide.button.click();
			const side = wide.screen.getByRole('group', { name: 'Session options' });
			await expect.element(side).toBeVisible();
			const box = side.element().getBoundingClientRect();
			expect([box.top, box.right, box.bottom]).toEqual([0, 667, 375]);
			const inner = side.getByRole('tablist').element().getBoundingClientRect();
			expect(inner.top).toBeGreaterThanOrEqual(insets.top);
			expect(inner.right).toBeLessThanOrEqual(667 - insets.right);
			expect(wide.covers.at(-1)).toEqual({ kind: 'sheet', edge: 'right', size: box.width });
		} finally {
			for (const side of Object.keys(insets)) {
				root.style.removeProperty(`--safe-${side}`);
			}
		}
	});

	it('C12: a control session has a Clipboard tab that talks to the machine', async () => {
		const { screen, button, toAgent } = await setup('control');
		await button.click();
		const sheet = screen.getByRole('group', { name: 'Session options' });
		await sheet.getByRole('tab', { name: 'Clipboard' }).click();
		await sheet.getByRole('textbox', { name: 'Text' }).fill('from my phone');
		await sheet.getByRole('button', { name: 'Send to machine' }).click();
		expect(toAgent).toEqual([{ type: 'clipboard-push', text: 'from my phone' }]);
	});

	it('FA5: a control session has Keys, Picture and Session tabs and opens on Keys', async () => {
		const { screen, button, onexit } = await setup('control');
		await button.click();
		const sheet = screen.getByRole('group', { name: 'Session options' });
		const tabs = sheet.getByRole('tab');
		await expect
			.poll(() => tabs.elements().map((tab) => tab.textContent.trim()))
			.toEqual(['Keys', 'Clipboard', 'Picture', 'Session']);
		await expect
			.element(sheet.getByRole('tab', { name: 'Keys' }))
			.toHaveAttribute('aria-selected', 'true');
		await expect.element(sheet.getByRole('button', { name: 'Show the keyboard' })).toBeVisible();

		await sheet.getByRole('tab', { name: 'Picture' }).click();
		await expect.element(sheet.getByRole('group', { name: 'Quality' })).toBeVisible();

		await sheet.getByRole('tab', { name: 'Session' }).click();
		await expect.element(sheet.getByText('Control', { exact: true })).toBeVisible();
		await expect.element(sheet.getByRole('group', { name: 'Touch input' })).toBeVisible();
		for (const name of ['Switch to view only', 'Leave full screen', 'Disconnect']) {
			await expect.element(sheet.getByRole('button', { name })).toBeVisible();
		}
		await sheet.getByRole('button', { name: 'Leave full screen' }).click();
		expect(onexit).toHaveBeenCalledOnce();
		await expect.element(sheet).not.toBeInTheDocument();

		// The tab chosen last is where the sheet opens again.
		await button.click();
		await expect
			.element(sheet.getByRole('tab', { name: 'Session' }))
			.toHaveAttribute('aria-selected', 'true');
	});

	it('FA5: a Screen tab shows only with more than one display', async () => {
		const { screen, button } = await setup('control', TWO_SCREENS);
		await button.click();
		const sheet = screen.getByRole('group', { name: 'Session options' });
		await sheet.getByRole('tab', { name: 'Screen' }).click();
		await expect.element(sheet.getByRole('button', { name: 'Right' })).toBeVisible();
	});

	it('F6, FA5: a watch-only session opens on Session, with no keys, keyboard or touch input', async () => {
		const { screen, button } = await setup('watch');
		await button.click();
		const sheet = screen.getByRole('group', { name: 'Session options' });
		await expect
			.poll(() =>
				sheet
					.getByRole('tab')
					.elements()
					.map((tab) => tab.textContent.trim())
			)
			.toEqual(['Picture', 'Session']);
		await expect
			.element(sheet.getByRole('tab', { name: 'Session' }))
			.toHaveAttribute('aria-selected', 'true');
		await expect.element(sheet.getByText('View only', { exact: true })).toBeVisible();
		await expect.element(sheet.getByRole('button', { name: 'Take control' })).toBeVisible();
		await expect.element(sheet.getByRole('button', { name: 'Disconnect' })).toBeVisible();
		await expect.element(sheet.getByRole('group', { name: 'Touch input' })).not.toBeInTheDocument();
		for (const name of ['Show the keyboard', /^Alt\+Tab/, 'More']) {
			await expect.element(sheet.getByRole('button', { name })).not.toBeInTheDocument();
		}
	});

	it('FA6: the keys wrap inside the sheet, and its Keys menu sends as the menu does', async () => {
		const { screen, button, sent, backToScreen } = await setup('control');
		await button.click();
		const sheet = screen.getByRole('group', { name: 'Session options' });
		const bar = sheet.getByRole('toolbar', { name: 'Keys' });
		await expect.element(bar).toBeVisible();
		const box = sheet.element().getBoundingClientRect();
		const keys = bar.getByRole('button').elements();
		expect(keys.length).toBeGreaterThan(6);
		for (const key of keys) {
			const at = key.getBoundingClientRect();
			expect(at.left).toBeGreaterThanOrEqual(box.left);
			expect(at.right).toBeLessThanOrEqual(box.right);
		}
		expect(bar.element().scrollWidth).toBeLessThanOrEqual(bar.element().clientWidth);

		await sheet.getByRole('button', { name: /^Alt\+Tab/ }).click();
		expect(sent).toEqual([
			{ type: 'key', code: 'AltLeft', key: 'Alt', down: true, altGr: false },
			{ type: 'key', code: 'Tab', key: 'Tab', down: true, altGr: false },
			{ type: 'key', code: 'Tab', key: 'Tab', down: false, altGr: false },
			{ type: 'key', code: 'AltLeft', key: 'Alt', down: false, altGr: false }
		]);
		expect(backToScreen).toHaveBeenCalled();
	});

	it('FA7: a tab taller than the sheet scrolls inside it, with a fade where there is more', async () => {
		await page.viewport(667, 375);
		const { screen, button } = await setup('control');
		await button.click();
		const sheet = screen.getByRole('group', { name: 'Session options' });
		await sheet.getByRole('button', { name: 'More' }).click();
		const fade = (where: 'top' | 'bottom') => sheet.element().querySelector(`.fade.${where}`);
		await expect.poll(() => fade('bottom')).not.toBeNull();
		expect(fade('top')).toBeNull();

		const scroll = sheet.getByRole('tabpanel').element();
		scroll.scrollTop = scroll.scrollHeight;
		await expect.poll(() => fade('bottom')).toBeNull();
		await expect.poll(() => fade('top')).not.toBeNull();
		// The sheet itself stays inside the screen.
		expect(sheet.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(375);

		// On a taller screen the Session tab fits, so it has no fade.
		await page.viewport(667, 600);
		await sheet.getByRole('tab', { name: 'Session' }).click();
		await expect.poll(() => [fade('top'), fade('bottom')]).toEqual([null, null]);
	});

	it('FA9: Show the keyboard keeps typing on the machine and folds the sheet to the key bar at the top', async () => {
		const { screen, button, sent } = await setup('control');
		await button.click();
		const sheet = screen.getByRole('group', { name: 'Session options' });
		await sheet.getByRole('button', { name: 'Show the keyboard' }).click();
		const typing = screen.getByRole('textbox', { name: 'Type on the machine' });
		await expect.element(typing).toHaveFocus();
		await expect.element(sheet.getByRole('tablist')).not.toBeInTheDocument();
		await expect.element(sheet.getByRole('button', { name: /^Alt\+Tab/ })).not.toBeInTheDocument();
		await expect.element(sheet.getByRole('button', { name: 'Hide the keyboard' })).toBeVisible();
		expect(sheet.element().getBoundingClientRect().top).toBe(0);

		await userEvent.keyboard('hi');
		expect(sent.filter((message) => message.type === 'text')).not.toEqual([]);
		await sheet.getByRole('button', { name: 'Escape', exact: true }).click();
		await expect.element(typing).toHaveFocus();
	});

	it('SF15: Upload files is in the Session tab only when sending is allowed', async () => {
		const upload = vi.fn();
		const allowed = await setup('control', [], upload);
		await allowed.button.click();
		const sheet = allowed.screen.getByRole('group', { name: 'Session options' });
		await sheet.getByRole('tab', { name: 'Session' }).click();
		await sheet.getByRole('button', { name: 'Upload files' }).click();
		expect(upload).toHaveBeenCalledTimes(1);
		await allowed.screen.unmount();
		const refused = await setup('control');
		await refused.button.click();
		const other = refused.screen.getByRole('group', { name: 'Session options' });
		await other.getByRole('tab', { name: 'Session' }).click();
		await expect.element(other.getByRole('button', { name: 'Disconnect' })).toBeVisible();
		await expect
			.element(other.getByRole('button', { name: 'Upload files' }))
			.not.toBeInTheDocument();
	});
});

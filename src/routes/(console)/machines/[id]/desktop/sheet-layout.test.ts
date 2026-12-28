import { describe, expect, it } from 'vitest';
import { CHROME_ACTIONS } from './session-actions.ts';
import {
	clearOf,
	NO_COVER,
	scrollEdges,
	SHEET_QUERY,
	sheetLayout,
	sheetTabs,
	shownPart
} from './sheet-layout.ts';

// SPEC-DESKTOP-FLOATING FA3, FA7; SPEC-PHONE-SESSIONS PS11, PS13.

const upright = { width: 351, height: 643 };
const onItsSide = { width: 643, height: 351 };

describe('the sheet', () => {
	it('FA3: is a bottom sheet on an upright screen, wherever the button is', () => {
		for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
			expect(sheetLayout(upright, { edge, at: 0.3 }, 48)).toEqual({ kind: 'bottom' });
		}
	});

	it("FA3: is a side panel on the button's edge on a screen on its side", () => {
		expect(sheetLayout(onItsSide, { edge: 'left', at: 0.9 }, 48)).toEqual({
			kind: 'side',
			side: 'left'
		});
		expect(sheetLayout(onItsSide, { edge: 'right', at: 0 }, 48)).toEqual({
			kind: 'side',
			side: 'right'
		});
	});

	it('FA3: on the side nearer the button when it sits on the top or bottom edge', () => {
		expect(sheetLayout(onItsSide, { edge: 'top', at: 0.2 }, 48)).toEqual({
			kind: 'side',
			side: 'left'
		});
		expect(sheetLayout(onItsSide, { edge: 'bottom', at: 0.8 }, 48)).toEqual({
			kind: 'side',
			side: 'right'
		});
	});

	it('FA7: shows a fade at each end that has more to scroll to, and none when it all fits', () => {
		expect(scrollEdges({ scrollTop: 0, clientHeight: 200, scrollHeight: 200 })).toEqual({
			above: false,
			below: false
		});
		expect(scrollEdges({ scrollTop: 0, clientHeight: 200, scrollHeight: 500 })).toEqual({
			above: false,
			below: true
		});
		expect(scrollEdges({ scrollTop: 150, clientHeight: 200, scrollHeight: 500 })).toEqual({
			above: true,
			below: true
		});
		expect(scrollEdges({ scrollTop: 300, clientHeight: 200, scrollHeight: 500 })).toEqual({
			above: true,
			below: false
		});
	});

	it('DP8: has a tab for every session action, and Session always', () => {
		expect(sheetTabs(CHROME_ACTIONS).map((tab) => tab.label)).toEqual([
			'Keys',
			'Clipboard',
			'Picture',
			'Screen',
			'Session'
		]);
		expect(sheetTabs(['settings', 'disconnect']).map((tab) => tab.value)).toEqual([
			'picture',
			'session'
		]);
		expect(sheetTabs([]).map((tab) => tab.value)).toEqual(['session']);
	});
});

describe('which screens get the sheet', () => {
	it('FB8: windows under 900px wide, and touch screens under 600px tall', () => {
		expect(SHEET_QUERY).toBe('(max-width: 899px), (pointer: coarse) and (max-height: 599px)');
	});
});

describe('what the sheet covers', () => {
	const screen = { left: 0, top: 0, width: 360, height: 780 };

	it('PS13: the part left showing is the screen less the sheet, on whichever edge it sits', () => {
		const part = (edge: 'top' | 'bottom' | 'left' | 'right', size: number) =>
			shownPart(screen, screen, { kind: 'sheet', edge, size }, screen);
		expect(shownPart(screen, screen, NO_COVER, screen)).toEqual(screen);
		expect(part('bottom', 300)).toEqual({ ...screen, height: 480 });
		expect(part('top', 80)).toEqual({ ...screen, top: 80, height: 700 });
		expect(part('left', 160)).toEqual({ ...screen, left: 160, width: 200 });
		expect(part('right', 160)).toEqual({ ...screen, width: 200 });
	});

	it('PS13: a picture inside the safe areas loses only what the sheet covers of it', () => {
		const picture = { left: 0, top: 40, width: 360, height: 720 };
		expect(
			shownPart(picture, screen, { kind: 'sheet', edge: 'bottom', size: 300 }, screen)
		).toEqual({ left: 0, top: 40, width: 360, height: 440 });
	});

	it('PS13: with the phone keyboard up, the part under the keyboard does not count', () => {
		const aboveKeyboard = { ...screen, height: 460 };
		expect(
			shownPart(screen, screen, { kind: 'sheet', edge: 'top', size: 120 }, aboveKeyboard)
		).toEqual({ ...screen, top: 120, height: 340 });
	});

	it('PS11: the button moves only as far as it must to be clear of the sheet', () => {
		const room = { left: 0, top: 0, right: 336, bottom: 400 };
		expect(clearOf({ x: 288, y: 100 }, room, 48)).toEqual({ x: 288, y: 100 });
		expect(clearOf({ x: 288, y: 700 }, room, 48)).toEqual({ x: 288, y: 352 });
		expect(clearOf({ x: 0, y: 0 }, { ...room, left: 170, top: 90 }, 48)).toEqual({ x: 170, y: 90 });
	});
});

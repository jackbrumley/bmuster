import {
	cornerOf,
	upright,
	type Area,
	type Edge,
	type FloatingPosition
} from './floating-position.ts';
import type { Box, Point } from './input.ts';
import type { ChromeAction } from './session-actions.ts';

/**
 * The shape of the full-screen controls sheet (SPEC-DESKTOP-FLOATING,
 * option A): a bottom sheet on an upright screen, where width is short and
 * height is not; a full-height side panel on a screen on its side, where
 * height is short. The panel goes on the button's side.
 */
/**
 * The screens where the floating controls are the button and its sheet,
 * never the bar (SPEC-DESKTOP-FLOATING FB8): windows narrower than the
 * console's sidebar breakpoint, whatever the pointer, and touch screens
 * shorter than 600px (a phone on its side, as in PHONE_QUERY). Wider or
 * taller touch screens (tablets) get the bar.
 */
export const SHEET_QUERY = '(max-width: 899px), (pointer: coarse) and (max-height: 599px)';

export type SheetLayout = { kind: 'bottom' } | { kind: 'side'; side: 'left' | 'right' };

export function sheetLayout(area: Area, position: FloatingPosition, size: number): SheetLayout {
	if (area.height > area.width) {
		return { kind: 'bottom' };
	}
	if (upright(position.edge)) {
		return { kind: 'side', side: position.edge === 'left' ? 'left' : 'right' };
	}
	const centre = cornerOf(position, area, size).x + size / 2;
	return { kind: 'side', side: centre < area.width / 2 ? 'left' : 'right' };
}

/** What the open sheet covers of the stage: `size` page pixels from one edge, its whole length. */
export type SheetCover = { kind: 'none' } | { kind: 'sheet'; edge: Edge; size: number };

export const NO_COVER: SheetCover = { kind: 'none' };

/** The edge the sheet sits against; folded around the phone's keyboard, always the top. */
export function sheetEdge(layout: SheetLayout, typing: boolean): Edge {
	if (typing) {
		return 'top';
	}
	return layout.kind === 'bottom' ? 'bottom' : layout.side;
}

/**
 * The part of the picture's box on the page that shows beside the sheet
 * (SPEC-PHONE-SESSIONS part D, 5) and inside `visible`, the page above the
 * phone's keyboard. The box can be smaller than the stage (safe areas).
 */
export function shownPart(box: Box, stage: Box, cover: SheetCover, visible: Box): Box {
	const covered = (edge: Edge) => (cover.kind === 'sheet' && cover.edge === edge ? cover.size : 0);
	const left = Math.max(box.left, stage.left + covered('left'), visible.left);
	const top = Math.max(box.top, stage.top + covered('top'), visible.top);
	const right = Math.min(
		box.left + box.width,
		stage.left + stage.width - covered('right'),
		visible.left + visible.width
	);
	const bottom = Math.min(
		box.top + box.height,
		stage.top + stage.height - covered('bottom'),
		visible.top + visible.height
	);
	return { left, top, width: Math.max(right - left, 0), height: Math.max(bottom - top, 0) };
}

/** The room beside the sheet where the controls button may sit, inside the button's area. */
export type Room = { left: number; top: number; right: number; bottom: number };

/** The button's top-left corner moved only as far as it takes to sit inside `room`. */
export function clearOf(corner: Point, room: Room, size: number): Point {
	return {
		x: Math.max(Math.min(corner.x, room.right - size), room.left),
		y: Math.max(Math.min(corner.y, room.bottom - size), room.top)
	};
}

/** Whether a scroll box has more to show above and below, for its fade cues. */
export function scrollEdges(box: {
	scrollTop: number;
	clientHeight: number;
	scrollHeight: number;
}): {
	above: boolean;
	below: boolean;
} {
	// A pixel of slack: browsers round fractional heights.
	return {
		above: box.scrollTop > 1,
		below: box.scrollTop + box.clientHeight < box.scrollHeight - 1
	};
}

export type SheetTab = 'keys' | 'clipboard' | 'picture' | 'screen' | 'session';

/** The sheet's tabs, in order. */
const TABS: readonly { value: SheetTab; label: string }[] = [
	{ value: 'keys', label: 'Keys' },
	{ value: 'clipboard', label: 'Clipboard' },
	{ value: 'picture', label: 'Picture' },
	{ value: 'screen', label: 'Screen' },
	{ value: 'session', label: 'Session' }
];

/**
 * The tab each session action lives in (SPEC-DESKTOP 23): a new action does
 * not compile until it has one.
 */
const HOME: Record<ChromeAction, SheetTab> = {
	mode: 'session',
	keys: 'keys',
	clipboard: 'clipboard',
	upload: 'session',
	download: 'session',
	transfers: 'session',
	settings: 'picture',
	zoom: 'picture',
	display: 'screen',
	disconnect: 'session'
};

/** Session always (it holds the exit), each other tab while an action of its own is on offer. */
export function sheetTabs(actions: readonly ChromeAction[]): { value: SheetTab; label: string }[] {
	return TABS.filter(
		(tab) => tab.value === 'session' || actions.some((action) => HOME[action] === tab.value)
	);
}

import type { InputMessage } from '#lib/domain/desktop/messages.ts';
import type { InputKind } from './cursor-plan.ts';
import { underCentre } from './fixed-cursor.ts';
import { KeyFilter, toDisplay, type Geometry, type Point } from './input.ts';
import type { CursorFeed } from './local-cursor.ts';
import { TouchGestures, type Later, type TouchMode } from './touch-gestures.ts';
import { edgePanned, sameZoom, zoomAt, zoomed, zoomedBox, type Zoom } from './zoom.ts';

/**
 * Joins the viewer's mouse, keyboard and fingers on the screen element to
 * the session (SPEC-DESKTOP 5.3, R7): mouse moves once per animation frame
 * and button changes at once, keys by position through the AltGr filter,
 * touch through the trackpad or touch gestures, and release-all whenever
 * the page loses focus or is hidden.
 *
 * The listeners are attached here, not in the template, because the wheel
 * and touch ones must cancel the page's own scrolling (not passive), and
 * the screen takes the keyboard like any remote desktop window. A pinch
 * zooms the picture in the browser (`zoom`), and the mouse maps through
 * that zoom too. Events
 * whose target is a control laid over the screen never reach the machine.
 */

export type ScreenInputHost = {
	send: (message: InputMessage) => void;
	/** False for a watch-only session or before the machine's end is open. */
	controlling: () => boolean;
	/** The unzoomed picture box, the picture's size and the display's. */
	geometry: () => Geometry | undefined;
	touchMode: () => TouchMode;
	/** Draws the picture at this zoom. */
	zoom: (zoom: Zoom) => void;
	readZoom: () => Zoom;
	canPan: () => boolean;
	/** The local cursor (SPEC-DESKTOP 22): told where each pointer message went. */
	cursor: CursorFeed;
};

export type ScreenInput = {
	/** Takes the input off again. */
	detach: () => void;
	/**
	 * Fixed cursor: puts the pointer's pixel back under the centre, after the
	 * view changed around it. The machine hears nothing.
	 */
	recentre: () => void;
};

/**
 * A finger is on the screen while the phone's keyboard types for the machine
 * (the key bar's typing area): the tap must not take the focus, or the
 * keyboard would go away.
 */
function typing(): boolean {
	return document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable;
}

export function attachScreenInput(surface: HTMLElement, host: ScreenInputHost): ScreenInput {
	const send = (message: InputMessage) => {
		if (host.controlling()) {
			host.send(message);
		}
	};
	const pointer = (x: number, y: number, buttons: number, kind: InputKind) => {
		if (host.controlling()) {
			host.send({ type: 'pointer', x, y, buttons });
			host.cursor.sent(x, y, kind);
		}
	};
	const later: Later = (run, ms) => {
		const timer = setTimeout(run, ms);
		return () => {
			clearTimeout(timer);
		};
	};
	const keys = new KeyFilter(send, later);
	const gestures = new TouchGestures(
		{
			pointer: (x, y, buttons) => {
				pointer(x, y, buttons, 'touch');
			},
			wheel: (dx, dy) => {
				send({ type: 'wheel', dx, dy, mode: 'pixel' });
			},
			zoom: (zoom) => {
				host.zoom(zoom);
			}
		},
		() => host.geometry(),
		later
	);
	/** A finger has placed the pointer; until then the fixed cursor is wherever the picture's middle is. */
	let placed = false;
	/** The last press on the screen was a finger's. */
	let byFinger = false;
	const recentre = () => {
		const shape = host.geometry();
		if (shape === undefined || host.touchMode() !== 'fixed') {
			return;
		}
		const { width, height } = shape.display;
		gestures.syncZoom(host.readZoom());
		gestures.mode = 'fixed';
		gestures.position = placed
			? {
					x: Math.min(gestures.position.x, width - 1),
					y: Math.min(gestures.position.y, height - 1)
				}
			: { x: Math.round(width / 2), y: Math.round(height / 2) };
		gestures.recentre();
	};
	let pendingMove: { x: number; y: number; buttons: number } | undefined;
	// Edge pan while zoomed (SPEC-DESKTOP-FLOATING FA18): every frame while a finger is down,
	// so a still finger with the pointer in the margin creeps the view.
	let panFrame: number | undefined;
	let panAt = 0;
	const panStep = (now: number) => {
		// A long gap (a hidden tab) moves at most a few frames' worth.
		const elapsed = Math.min(Math.max(now - panAt, 0), 50);
		panAt = now;
		panFrame = gestures.edgePan(elapsed) ? requestAnimationFrame(panStep) : undefined;
	};
	const startPan = () => {
		if (panFrame === undefined) {
			panAt = performance.now();
			panFrame = requestAnimationFrame(panStep);
		}
	};
	let moveScheduled = false;

	const mouseAt = (point: Point, zoom: Zoom) => {
		const shape = host.geometry();
		return shape === undefined
			? undefined
			: toDisplay(point, zoomedBox(shape.box, zoom), shape.picture, shape.display);
	};
	let mouse: (Point & { buttons: number }) | undefined;
	let mouseFrame: number | undefined;
	let mouseAtTime = 0;
	const mousePan = (now: number) => {
		mouseFrame = undefined;
		const shape = host.geometry();
		const current = host.readZoom();
		if (shape === undefined || mouse === undefined || !zoomed(current) || !host.canPan()) {
			return;
		}
		// A letterbox bar can sit beside a pannable edge, especially with All screens.
		const { left, top, width, height } = shape.box;
		if (mouse.x < left || mouse.y < top || mouse.x >= left + width || mouse.y >= top + height) {
			return;
		}
		const elapsed = Math.min(Math.max(now - mouseAtTime, 0), 50);
		const next = edgePanned(current, shape.box, shape.picture, mouse, elapsed);
		if (sameZoom(next, current) && elapsed > 0) {
			return;
		}
		mouseAtTime = now;
		pendingMove = undefined;
		host.zoom(next);
		const at = mouseAt(mouse, next);
		if (at !== undefined) {
			pointer(at.x, at.y, mouse.buttons, 'mouse');
		}
		mouseFrame = requestAnimationFrame(mousePan);
	};
	const clearMouse = () => {
		mouse = undefined;
		pendingMove = undefined;
		if (mouseFrame !== undefined) {
			cancelAnimationFrame(mouseFrame);
			mouseFrame = undefined;
		}
	};
	const rememberMouse = (event: PointerEvent) => {
		mouse = { x: event.clientX, y: event.clientY, buttons: event.buttons };
		if (mouseFrame === undefined && zoomed(host.readZoom())) {
			mouseAtTime = performance.now();
			mouseFrame = requestAnimationFrame(mousePan);
		}
	};

	const button = (event: PointerEvent) => {
		rememberMouse(event);
		const at = mouseAt({ x: event.clientX, y: event.clientY }, host.readZoom());
		if (at !== undefined) {
			pendingMove = undefined;
			pointer(at.x, at.y, event.buttons, 'mouse');
		}
	};
	const releaseAll = () => {
		keys.reset();
		gestures.cancel();
		clearMouse();
		send({ type: 'release-all' });
	};
	const onVisibility = () => {
		if (document.visibilityState === 'hidden') {
			releaseAll();
		}
	};

	const detachers: (() => void)[] = [];
	const on = <K extends keyof HTMLElementEventMap>(
		name: K,
		listener: (event: HTMLElementEventMap[K]) => void
	) => {
		const onScreen = (event: HTMLElementEventMap[K]) => {
			// Controls drawn over the screen (the full-screen bar) keep their own
			// clicks and keys; only the screen itself feeds the machine.
			if (event.target === surface) {
				listener(event);
			}
		};
		surface.addEventListener(name, onScreen, { passive: false });
		detachers.push(() => {
			surface.removeEventListener(name, onScreen);
		});
	};
	on('pointerdown', (event) => {
		byFinger = event.pointerType === 'touch';
		if (byFinger) {
			if (typing()) {
				event.preventDefault();
			}
			clearMouse();
			gestures.syncZoom(host.readZoom());
			gestures.mode = host.touchMode();
			// The trackpad carries on from where the cursor is shown.
			const shown = host.cursor.adoptable();
			const shape = host.geometry();
			if (shown !== undefined) {
				gestures.position = shown;
			} else if (!placed && gestures.mode === 'fixed' && shape !== undefined) {
				gestures.position = underCentre(gestures.zoom, shape);
			}
			placed = true;
			gestures.down(event.pointerId, event.clientX, event.clientY, event.timeStamp);
			startPan();
			return;
		}
		surface.focus();
		surface.setPointerCapture(event.pointerId);
		button(event);
	});
	// The mouse events a browser makes up after a tap move the focus too.
	on('mousedown', (event) => {
		if (byFinger && typing()) {
			event.preventDefault();
		}
	});
	on('pointermove', (event) => {
		if (event.pointerType === 'touch') {
			gestures.move(event.pointerId, event.clientX, event.clientY);
			startPan();
			return;
		}
		rememberMouse(event);
		const at = mouseAt({ x: event.clientX, y: event.clientY }, host.readZoom());
		if (at === undefined || !host.controlling()) {
			return;
		}
		pendingMove = { ...at, buttons: event.buttons };
		if (!moveScheduled) {
			moveScheduled = true;
			requestAnimationFrame(() => {
				moveScheduled = false;
				if (pendingMove !== undefined) {
					pointer(pendingMove.x, pendingMove.y, pendingMove.buttons, 'mouse');
					pendingMove = undefined;
				}
			});
		}
	});
	on('pointerup', (event) => {
		if (event.pointerType === 'touch') {
			gestures.up(event.pointerId, event.timeStamp);
			return;
		}
		button(event);
	});
	on('pointercancel', releaseAll);
	on('pointerleave', clearMouse);
	surface.addEventListener('pointerover', enteredControl);
	surface.addEventListener('focusin', enteredControl);
	function enteredControl(event: Event): void {
		if (event.target !== surface) {
			clearMouse();
		}
	}
	on('contextmenu', (event) => {
		event.preventDefault();
	});
	on('wheel', (event) => {
		const shape = host.geometry();
		if (event.ctrlKey && shape !== undefined) {
			event.preventDefault();
			const units = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
			const factor = Math.exp(Math.min(Math.max((-event.deltaY * units) / 200, -2), 2));
			host.zoom(
				zoomAt(
					host.readZoom(),
					factor,
					{ x: event.clientX, y: event.clientY },
					shape.box,
					shape.picture
				)
			);
			return;
		}
		if (!host.controlling()) {
			return;
		}
		event.preventDefault();
		const mode = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 'pixel' : 'line';
		send({ type: 'wheel', dx: event.deltaX, dy: event.deltaY, mode });
	});
	const key = (event: KeyboardEvent, down: boolean) => {
		if (!host.controlling()) {
			return;
		}
		event.preventDefault();
		if (down) {
			keys.down(event.code, event.key);
		} else {
			keys.up(event.code, event.key);
		}
	};
	on('keydown', (event) => {
		key(event, true);
	});
	on('keyup', (event) => {
		key(event, false);
	});
	surface.tabIndex = 0;
	window.addEventListener('blur', releaseAll);
	document.addEventListener('visibilitychange', onVisibility);
	const detach = () => {
		for (const takeOff of detachers) {
			takeOff();
		}
		surface.removeEventListener('pointerover', enteredControl);
		surface.removeEventListener('focusin', enteredControl);
		clearMouse();
		window.removeEventListener('blur', releaseAll);
		document.removeEventListener('visibilitychange', onVisibility);
		keys.reset();
		gestures.cancel();
		if (panFrame !== undefined) {
			cancelAnimationFrame(panFrame);
		}
	};
	return { detach, recentre };
}

import {
	blankCursor,
	cursorCrop,
	cssCursorSize,
	cssCursorValues,
	cursorScale,
	displayToFrame,
	frameToDisplay,
	movedByItself,
	planCursor,
	SETTLE_MS,
	type Crop,
	type CssCursor,
	type CursorSize,
	type CursorState,
	type InputKind
} from './cursor-plan.ts';
import { contentBox, type Geometry, type Point } from './input.ts';
import type { Zoom } from './zoom.ts';

/**
 * The remote cursor in the browser (SPEC-DESKTOP 4.2 and 22): the shapes
 * the agent sends once, where it says the cursor is, and where we last sent
 * the pointer. `cursor-plan.ts` decides what shows; this draws it: the
 * stage's CSS cursor for a mouse (drawn by the viewer's own computer, with
 * no lag), the cursor canvas otherwise. While a finger drives, the canvas
 * always has something to draw: the last shape that showed, or a plain
 * arrow when none has (SPEC-PHONE-SESSIONS part D, 7). Nothing here touches
 * the machine's own cursor.
 */

type Shape = {
	image: ImageBitmap;
	hotspotX: number;
	hotspotY: number;
	/** Fully transparent: a program hides its cursor with it. */
	blank: boolean;
	/** CSS cursor values by shown size and pixel ratio. */
	css: Map<string, string[]>;
};

export type LocalCursorHost = {
	/** The unzoomed picture box, the picture's size and the display's. */
	geometry: () => Geometry | undefined;
	zoom: () => Zoom;
	/** False for a watch-only session or before the machine's end is open. */
	controlling: () => boolean;
};

/** What the screen input tells the cursor, and asks of it. */
export type CursorFeed = {
	/** We sent the pointer to this display point. */
	sent: (x: number, y: number, kind: InputKind) => void;
	/**
	 * Where the trackpad should carry on from, in display pixels: the
	 * reported cursor when it moved without our input; otherwise undefined.
	 */
	adoptable: () => Point | undefined;
};

/** A picture of `shape` at `size` CSS pixels and `ratio` device pixels per CSS pixel. */
function pictureUrl(shape: Shape, size: CursorSize, ratio: number): string {
	const canvas = document.createElement('canvas');
	canvas.width = Math.max(1, Math.round(size.width * ratio));
	canvas.height = Math.max(1, Math.round(size.height * ratio));
	canvas.getContext('2d')?.drawImage(shape.image, 0, 0, canvas.width, canvas.height);
	return canvas.toDataURL('image/png');
}

/** The image's padding trimmed (cursorCrop); the whole image where pixels cannot be read. */
function readImage(image: ImageBitmap, hotspot: Point): { crop: Crop; blank: boolean } {
	const size = { width: image.width, height: image.height };
	const context = new OffscreenCanvas(size.width, size.height).getContext('2d');
	if (context === null) {
		return { crop: { x: 0, y: 0, ...size }, blank: false };
	}
	context.drawImage(image, 0, 0);
	const rgba = context.getImageData(0, 0, size.width, size.height).data;
	return { crop: cursorCrop(rgba, size, hotspot), blank: blankCursor(rgba) };
}

/** The plain arrow's outline, in cursor image pixels from its tip, which is the hotspot. */
const ARROW: readonly (readonly [number, number])[] = [
	[0, 0],
	[0, 17],
	[4, 13.5],
	[6.5, 19],
	[9.5, 17.7],
	[7, 12.3],
	[12, 12]
];

/** Draws the plain arrow with its tip at `tip`: white with a black edge, like most machines' own. */
function drawArrow(context: CanvasRenderingContext2D, tip: Point): void {
	context.save();
	context.translate(tip.x, tip.y);
	context.beginPath();
	for (const [x, y] of ARROW) {
		context.lineTo(x, y);
	}
	context.closePath();
	context.lineJoin = 'round';
	context.lineWidth = 2;
	context.strokeStyle = 'black';
	context.stroke();
	context.fillStyle = 'white';
	context.fill();
	context.restore();
}

export class LocalCursor implements CursorFeed {
	readonly #surface: HTMLElement;
	readonly #canvas: HTMLCanvasElement;
	readonly #host: LocalCursorHost;
	readonly #shapes = new Map<number, Shape>();
	#reported: { id: number; x: number; y: number; visible: boolean } | undefined;
	/** The last shape that could be seen, for a finger's cursor while the machine shows none. */
	#last: Shape | undefined;
	/** The agent has shown that its cursor is apart from the picture (`CursorState.separate`). */
	#separate = false;
	/** Where we last sent the pointer, in display pixels: a new stream size does not move it. */
	#sent: Point | undefined;
	#sentAt = -Infinity;
	#kind: InputKind = 'mouse';
	#over = false;
	#settle: ReturnType<typeof setTimeout> | undefined;
	/** The CSS cursor last set, so an unchanged one is not set again. */
	#applied = '';
	readonly #detach: () => void;

	constructor(surface: HTMLElement, canvas: HTMLCanvasElement, host: LocalCursorHost) {
		this.#surface = surface;
		this.#canvas = canvas;
		this.#host = host;
		const over = (event: PointerEvent) => {
			const next = event.pointerType !== 'touch' && event.target === surface;
			if (next !== this.#over) {
				this.#over = next;
				this.#render();
			}
		};
		const out = (event: PointerEvent) => {
			if (event.target === surface && this.#over) {
				this.#over = false;
				this.#render();
			}
		};
		surface.addEventListener('pointerover', over);
		surface.addEventListener('pointermove', over);
		surface.addEventListener('pointerout', out);
		this.#detach = () => {
			surface.removeEventListener('pointerover', over);
			surface.removeEventListener('pointermove', over);
			surface.removeEventListener('pointerout', out);
		};
	}

	/** The page is going away: the viewer's own cursor comes back. */
	detach(): void {
		this.#detach();
		clearTimeout(this.#settle);
		this.#surface.style.cursor = '';
		this.#applied = '';
	}

	/** The picture's size changed: the cursor canvas follows it. */
	resize(width: number, height: number): void {
		this.#canvas.width = width;
		this.#canvas.height = height;
		this.#render();
	}

	/** A shape from the agent. One that will not decode leaves the cursor as it was. */
	async shape(id: number, hotspotX: number, hotspotY: number, png: Uint8Array): Promise<void> {
		this.#separate = true;
		let shape: Shape;
		try {
			const whole = await createImageBitmap(new Blob([new Uint8Array(png)], { type: 'image/png' }));
			const { crop, blank } = readImage(whole, { x: hotspotX, y: hotspotY });
			const image = await createImageBitmap(whole, crop.x, crop.y, crop.width, crop.height);
			whole.close();
			shape = {
				image,
				hotspotX: hotspotX - crop.x,
				hotspotY: hotspotY - crop.y,
				blank,
				css: new Map()
			};
		} catch {
			// A finger gets the last shape or the plain arrow; the next shape may decode.
			this.#render();
			return;
		}
		const replaced = [this.#shapes.get(id)];
		this.#shapes.set(id, shape);
		if (!shape.blank) {
			replaced.push(this.#last);
			this.#last = shape;
		}
		this.#release(replaced);
		this.#render();
	}

	position(id: number, x: number, y: number, visible: boolean): void {
		// An agent whose picture holds the cursor only ever says "hidden, shape 0, at 0,0".
		this.#separate ||= visible || id !== 0 || x !== 0 || y !== 0;
		this.#reported = { id, x, y, visible };
		this.#render();
	}

	/** A new greeting: the agent sends its shapes and position again. A finger's cursor stays put. */
	forget(): void {
		const shapes = [...this.#shapes.values()];
		this.#shapes.clear();
		this.#release(shapes);
		this.#reported = undefined;
		if (this.#kind === 'mouse') {
			this.#sent = undefined;
		}
		this.#render();
	}

	/**
	 * Another display, or the same ones laid out anew: the position comes
	 * again, but not the shapes, which the agent sends once per greeting.
	 */
	displayChanged(): void {
		this.#reported = undefined;
		this.#render();
	}

	/** The machine shows other displays altogether, maybe with the cursor in their picture. */
	otherScreen(): void {
		this.#separate = false;
	}

	/** A new session: nothing sent and nothing known yet. */
	startOver(): void {
		this.#separate = false;
		this.#kind = 'mouse';
		this.forget();
	}

	/** Closes the images of shapes no longer kept. */
	#release(shapes: readonly (Shape | undefined)[]): void {
		const kept = new Set([...this.#shapes.values(), this.#last]);
		for (const shape of shapes) {
			if (shape !== undefined && !kept.has(shape)) {
				shape.image.close();
			}
		}
	}

	/** The picture or its place changed: draw the cursor where it belongs now. */
	redraw(): void {
		this.#render();
	}

	sent(x: number, y: number, kind: InputKind): void {
		this.#sent = { x, y };
		this.#sentAt = performance.now();
		this.#kind = kind;
		clearTimeout(this.#settle);
		// Once our input rests, the agent's position counts again.
		this.#settle = setTimeout(() => {
			this.#render();
		}, SETTLE_MS + 20);
		this.#render();
	}

	adoptable(): Point | undefined {
		const geometry = this.#host.geometry();
		const state = this.#state();
		const reported = this.#reported;
		if (geometry === undefined || reported?.visible !== true) {
			return undefined;
		}
		if (!movedByItself(state, reported)) {
			return undefined;
		}
		return frameToDisplay(reported, geometry.picture, geometry.display);
	}

	/** Where we last sent the pointer, in frame pixels, inside the display on show. */
	#sentInFrame(): Point | undefined {
		const geometry = this.#host.geometry();
		if (this.#sent === undefined || geometry === undefined) {
			return undefined;
		}
		const { display, picture } = geometry;
		const inside = {
			x: Math.min(this.#sent.x, display.width - 1),
			y: Math.min(this.#sent.y, display.height - 1)
		};
		return displayToFrame(inside, display, picture);
	}

	#state(): CursorState {
		const reported = this.#reported;
		const shape = reported === undefined ? undefined : this.#shapes.get(reported.id);
		return {
			controlling: this.#host.controlling(),
			kind: this.#kind,
			// A visible cursor whose shape is still decoding leaves the viewer's alone for that moment.
			reportsCursor: this.#shapes.size > 0 && (reported?.visible !== true || shape !== undefined),
			separate: this.#separate,
			reported,
			sent: this.#sentInFrame(),
			over: this.#over,
			sinceInput: performance.now() - this.#sentAt,
			fits: shape !== undefined && this.#cssSize(shape) !== undefined
		};
	}

	/** The shape's CSS cursor size at the picture's shown scale and zoom. */
	#cssSize(shape: Shape): CursorSize | undefined {
		const geometry = this.#host.geometry();
		if (geometry === undefined) {
			return undefined;
		}
		const content = contentBox(geometry.box, geometry.picture);
		const scale = cursorScale(content.width, geometry.picture.width, this.#host.zoom().scale);
		return cssCursorSize(shape.image, scale);
	}

	#render(): void {
		const state = this.#state();
		const plan = planCursor(state);
		this.#applyCss(plan.css);
		const context = this.#canvas.getContext('2d');
		if (context === null) {
			return;
		}
		context.clearRect(0, 0, this.#canvas.width, this.#canvas.height);
		if (plan.canvas.kind === 'none') {
			return;
		}
		const { x, y } = plan.canvas;
		const reported = this.#reported === undefined ? undefined : this.#shapes.get(this.#reported.id);
		const finger = state.controlling && state.kind === 'touch';
		const shape = finger && reported?.blank !== false ? this.#last : reported;
		if (shape !== undefined) {
			context.drawImage(shape.image, x - shape.hotspotX, y - shape.hotspotY);
		} else if (finger) {
			drawArrow(context, { x, y });
		}
	}

	#applyCss(css: CssCursor): void {
		const values = this.#cssValues(css);
		const key = values.join('\n');
		if (key === this.#applied) {
			return;
		}
		this.#applied = key;
		const style = this.#surface.style;
		style.cursor = '';
		// The first value the browser accepts wins (it ignores ones it cannot parse).
		for (const value of values) {
			style.cursor = value;
			if (style.cursor !== '') {
				return;
			}
		}
	}

	#cssValues(css: CssCursor): string[] {
		switch (css) {
			case 'default':
				return [];
			case 'none':
				return ['none'];
			case 'image': {
				const shape =
					this.#reported === undefined ? undefined : this.#shapes.get(this.#reported.id);
				const size = shape === undefined ? undefined : this.#cssSize(shape);
				if (shape === undefined || size === undefined) {
					return ['none'];
				}
				const ratio = Math.max(1, window.devicePixelRatio);
				const key = `${size.width}x${size.height}@${ratio}`;
				const cached = shape.css.get(key);
				if (cached !== undefined) {
					return cached;
				}
				const hotspot = {
					x: (shape.hotspotX * size.width) / shape.image.width,
					y: (shape.hotspotY * size.height) / shape.image.height
				};
				const pictures = [{ url: pictureUrl(shape, size, 1), pixelRatio: 1 }];
				if (ratio > 1) {
					// Sharp on a high-density screen; the plain one for a browser without image-set.
					pictures.unshift({ url: pictureUrl(shape, size, ratio), pixelRatio: ratio });
				}
				const values = cssCursorValues(pictures, hotspot);
				shape.css.set(key, values);
				return values;
			}
		}
	}
}

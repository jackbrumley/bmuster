import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { z } from 'zod';
import '#lib/ui/design-tokens.css';
import type { FakeSocket } from '#tests/helpers/fake-socket.ts';
import { batch, CONTROL, DISPLAYS, open, stubDesktopServer } from './desktop-test-harness.ts';

// SPEC-DESKTOP 22 LC8, LC9 and SPEC-PHONE-SESSIONS PS15: the local cursor on the desktop tab.

beforeEach(stubDesktopServer);

afterEach(() => {
	sessionStorage.clear();
});

/** A cursor message's 20-byte header (SPEC-DESKTOP 4.1) and its body. */
function cursorMessage(type: 3 | 4, body: number): { bytes: Uint8Array; view: DataView } {
	const bytes = new Uint8Array(20 + body);
	bytes.set([type, 0, 0, 1]);
	return { bytes, view: new DataView(bytes.buffer) };
}

/** An 8x8 opaque red cursor with its hotspot at (1, 1), as the agent sends a shape. */
async function cursorShape(id: number, colour = 'rgb(255, 0, 0)'): Promise<Uint8Array> {
	const canvas = new OffscreenCanvas(8, 8);
	const context = canvas.getContext('2d');
	if (context === null) throw new Error('no 2d context');
	context.fillStyle = colour;
	context.fillRect(0, 0, 8, 8);
	const blob = await canvas.convertToBlob({ type: 'image/png' });
	return shapeMessage(id, new Uint8Array(await blob.arrayBuffer()));
}

function shapeMessage(id: number, png: Uint8Array): Uint8Array {
	const { bytes, view } = cursorMessage(3, 8 + png.length);
	view.setUint32(20, id, true);
	view.setUint16(24, 1, true);
	view.setUint16(26, 1, true);
	bytes.set(png, 28);
	return bytes;
}

function cursorAt(id: number, x: number, y: number, visible: boolean): Uint8Array {
	const { bytes, view } = cursorMessage(4, 13);
	view.setUint32(20, id, true);
	view.setInt32(24, x, true);
	view.setInt32(28, y, true);
	bytes[32] = visible ? 1 : 0;
	return bytes;
}

/** The cursor canvas's alpha at a frame pixel: 255 where the remote cursor is drawn. */
function cursorAlpha(container: HTMLElement, x: number, y: number): number {
	const canvas = container.querySelector<HTMLCanvasElement>('canvas.cursor');
	return canvas?.getContext('2d')?.getImageData(x, y, 1, 1).data[3] ?? -1;
}

/** A 1920x960 picture of the 256x128 display, so an 8-pixel cursor fits a CSS cursor. */
const BIG_FRAME = { width: 1920, height: 960 };

const pointerMessage = z.object({ type: z.literal('pointer'), x: z.number(), y: z.number() });

describe('the local cursor', () => {
	it('LC8: a mouse wears the remote cursor as its CSS cursor, and the canvas draws none while they agree', async () => {
		const { screen, socket } = await open(CONTROL, 'Connect');
		socket.receive(batch(1, 1 | 4, [{ x: 0, y: 0, rgb: [1, 2, 3] }], BIG_FRAME));
		await expect.poll(() => socket.messages()).toContainEqual({ type: 'ack', seq: 1 });
		socket.receive(await cursorShape(7));
		socket.receive(cursorAt(7, 100, 50, true));
		// No input from us yet: the agent's cursor is drawn where it says.
		await expect.poll(() => cursorAlpha(screen.container, 101, 51)).toBe(255);

		const stage = screen.getByRole('application', { name: /Screen of/ });
		await userEvent.hover(stage, { position: { x: 60, y: 30 } });
		await expect.poll(() => stage.element().style.cursor).toMatch(/url\(/);
		const pointers = socket.messages().flatMap((message) => {
			const parsed = pointerMessage.safeParse(message);
			return parsed.success ? [parsed.data] : [];
		});
		const sent = pointers.at(-1);
		if (sent === undefined) throw new Error('no pointer sent');
		// The agent follows our pointer: one cursor, the viewer's own, even after input rests.
		const fx = Math.round(sent.x * 7.5);
		const fy = Math.round(sent.y * 7.5);
		socket.receive(cursorAt(7, fx, fy, true));
		await new Promise((done) => {
			setTimeout(done, 700);
		});
		expect(cursorAlpha(screen.container, fx + 1, fy + 1)).toBe(0);
		expect(cursorAlpha(screen.container, 101, 51)).toBe(0);

		// Someone at the machine moves it: the reported cursor shows again.
		socket.receive(cursorAt(7, 900, 400, true));
		await expect.poll(() => cursorAlpha(screen.container, 901, 401)).toBe(255);

		// Hidden at the machine (a game): hidden here too.
		socket.receive(cursorAt(7, 900, 400, false));
		await expect.poll(() => stage.element().style.cursor).toBe('none');
		expect(cursorAlpha(screen.container, 901, 401)).toBe(0);
	});

	it('LC9: view only keeps the viewer cursor and draws the agent cursor', async () => {
		const { screen, socket } = await open(CONTROL, 'Watch only');
		socket.receive(batch(1, 1 | 4, [{ x: 0, y: 0, rgb: [1, 2, 3] }], BIG_FRAME));
		await expect.poll(() => socket.messages()).toContainEqual({ type: 'ack', seq: 1 });
		socket.receive(await cursorShape(7));
		socket.receive(cursorAt(7, 100, 50, true));
		const stage = screen.getByRole('application', { name: /Screen of/ });
		await userEvent.hover(stage, { position: { x: 60, y: 30 } });
		await expect.poll(() => cursorAlpha(screen.container, 101, 51)).toBe(255);
		socket.receive(cursorAt(7, 100, 50, false));
		await expect.poll(() => cursorAlpha(screen.container, 101, 51)).toBe(0);
		expect(stage.element().style.cursor).toBe('');
	});
});

/** What the cursor canvas shows: how many pixels it has drawn, and the colour of one of them. */
function drawn(container: HTMLElement): {
	pixels: number;
	left: number;
	top: number;
	red: boolean;
} {
	const canvas = container.querySelector<HTMLCanvasElement>('canvas.cursor');
	const image = canvas?.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height);
	const seen = { pixels: 0, left: Infinity, top: Infinity, red: true };
	for (let at = 0; at < (image?.data.length ?? 0); at += 4) {
		if ((image?.data[at + 3] ?? 0) > 0) {
			const pixel = at / 4;
			seen.pixels += 1;
			seen.left = Math.min(seen.left, pixel % (image?.width ?? 1));
			seen.top = Math.min(seen.top, Math.floor(pixel / (image?.width ?? 1)));
			seen.red &&= image?.data[at] === 255 && image.data[at + 1] === 0;
		}
	}
	return seen;
}

describe('the cursor while a finger drives (PS15)', () => {
	/** A control session with a first picture, and a tap at the middle of the stage. */
	async function touched(before: (socket: FakeSocket) => void) {
		localStorage.setItem('bmuster.desktop.touchInput', 'touch');
		const { screen, socket } = await open(CONTROL, 'Connect');
		socket.receive(batch(1, 1 | 4, [{ x: 0, y: 0, rgb: [1, 2, 3] }], BIG_FRAME));
		await expect.poll(() => socket.messages()).toContainEqual({ type: 'ack', seq: 1 });
		before(socket);
		const stage = screen.getByRole('application', { name: /Screen of/ }).element();
		const box = stage.getBoundingClientRect();
		for (const type of ['pointerdown', 'pointerup']) {
			stage.dispatchEvent(
				new PointerEvent(type, {
					pointerId: 5,
					pointerType: 'touch',
					clientX: box.left + box.width / 2,
					clientY: box.top + box.height / 2,
					bubbles: true,
					cancelable: true
				})
			);
		}
		return { screen, socket, container: screen.container };
	}

	it('PS15: stays where the pointer was sent, in its last shape, while the machine hides it', async () => {
		const shape = await cursorShape(7);
		const { socket, container } = await touched((opened) => {
			opened.receive(shape);
			opened.receive(cursorAt(7, 960, 480, true));
		});
		await expect.poll(() => drawn(container).pixels).toBe(64);
		socket.receive(cursorAt(7, 960, 480, false));
		await new Promise((done) => {
			setTimeout(done, 700);
		});
		expect(drawn(container)).toEqual({ pixels: 64, left: 959, top: 479, red: true });
		// Hidden by a blank image instead (X11 programs do this): the last real shape stays.
		socket.receive(await cursorShape(8, 'rgba(0, 0, 0, 0)'));
		socket.receive(cursorAt(8, 960, 480, true));
		await new Promise((done) => {
			setTimeout(done, 100);
		});
		expect(drawn(container)).toEqual({ pixels: 64, left: 959, top: 479, red: true });
	});

	it('PS15: a plain arrow when a shape will not decode, with no unhandled rejection', async () => {
		const unhandled = vi.fn((event: PromiseRejectionEvent) => {
			event.preventDefault();
		});
		window.addEventListener('unhandledrejection', unhandled);
		try {
			const { container } = await touched((opened) => {
				opened.receive(shapeMessage(7, new Uint8Array([1, 2, 3])));
				opened.receive(cursorAt(7, 960, 480, true));
			});
			await expect.poll(() => drawn(container).pixels).toBeGreaterThan(40);
			// The tip is on the pointer's pixel, inside a one-pixel edge.
			expect(drawn(container)).toMatchObject({ left: 959, top: 479, red: false });
			await new Promise((done) => {
				setTimeout(done, 100);
			});
			expect(unhandled).not.toHaveBeenCalled();
		} finally {
			window.removeEventListener('unhandledrejection', unhandled);
		}
	});

	it('PS15: a plain arrow before any shape arrives, once the machine says where its cursor is', async () => {
		const { container } = await touched((opened) => {
			// Hidden, but a real shape id: this agent reports its cursor apart from the picture.
			opened.receive(cursorAt(9, 12, 34, false));
		});
		await expect.poll(() => drawn(container).pixels).toBeGreaterThan(40);
	});

	it('PS15: no second cursor over a picture that has its own', async () => {
		const { container } = await touched((opened) => {
			// What the Wayland portal's agent sends, and all it ever sends.
			opened.receive(cursorAt(0, 0, 0, false));
		});
		await new Promise((done) => {
			setTimeout(done, 700);
		});
		expect(drawn(container).pixels).toBe(0);
	});

	it('PS15: keeps its shape on another display, whose agent sends each shape only once', async () => {
		const shape = await cursorShape(7);
		const second = { ...DISPLAYS.list[0], id: 'second', name: 'Second', x: 256, primary: false };
		const both = { ...DISPLAYS, list: [...DISPLAYS.list, second], viewportGeneration: 1 };
		const { socket, container } = await touched((opened) => {
			opened.receive(JSON.stringify(both));
			opened.receive(batch(2, 1 | 4, [{ x: 0, y: 0, rgb: [1, 2, 3] }], { width: 64, height: 64 }));
			opened.receive(shape);
			opened.receive(cursorAt(7, 32, 32, true));
		});
		socket.receive(JSON.stringify({ ...both, current: 'second', viewportGeneration: 2 }));
		socket.receive(batch(3, 1 | 4, [{ x: 0, y: 0, rgb: [1, 2, 3] }], { width: 64, height: 64 }));
		socket.receive(cursorAt(7, 0, 0, false));
		await expect.poll(() => drawn(container)).toMatchObject({ pixels: 64, red: true });
	});
});

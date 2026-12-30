import { afterEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import '#lib/ui/design-tokens.css';
import { askWhoIsThere, confirmation } from './confirm-action.svelte.ts';
import ConfirmDialog from './confirm-dialog.svelte';
import { showOnTop } from './dialog-on-top.ts';

// A dialog stays above full screen (SPEC-RECHECK RC8, RC9, RC10).

const cleanUps: (() => void)[] = [];

afterEach(async () => {
	if (document.fullscreenElement !== null) await document.exitFullscreen();
	await expect.poll(() => document.fullscreenElement).toBeNull();
	for (const cleanUp of cleanUps.splice(0)) cleanUp();
	if (confirmation.current.kind === 'asking') confirmation.current.answer({ kind: 'no' });
});

/** Runs `during` in the tap that asks for full screen, before the browser has entered it. */
async function enterFullScreen(during: () => void): Promise<void> {
	const stage = document.createElement('div');
	stage.style.background = 'rgb(0, 0, 0)';
	const button = document.createElement('button');
	button.textContent = 'Enter full screen';
	let entered: Promise<void> = Promise.resolve();
	button.addEventListener('click', () => {
		entered = stage.requestFullscreen();
		during();
	});
	document.body.append(stage, button);
	cleanUps.push(() => {
		stage.remove();
		button.remove();
	});
	await page.getByRole('button', { name: 'Enter full screen' }).click();
	await entered;
	await expect.poll(() => document.fullscreenElement).toBe(stage);
	// The fullscreenchange event comes with the next frame, and the picture after it.
	await new Promise((done) => {
		requestAnimationFrame(() => requestAnimationFrame(done));
	});
}

/** The colour drawn at the middle of `element`: a hit test finds a covered dialog too, as all else is inert. */
async function drawnAt(element: Element): Promise<number[]> {
	const base64 = await page.screenshot({ save: false });
	const picture = await createImageBitmap(
		new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))])
	);
	const canvas = new OffscreenCanvas(picture.width, picture.height);
	const context = canvas.getContext('2d');
	if (context === null) throw new Error('no canvas');
	context.drawImage(picture, 0, 0);
	const box = element.getBoundingClientRect();
	const scale = picture.width / window.innerWidth;
	return [
		...context.getImageData(
			Math.round((box.left + box.width / 2) * scale),
			Math.round((box.top + box.height / 2) * scale),
			1,
			1
		).data
	].slice(0, 3);
}

function plainDialog(colour: string, size: number): HTMLDialogElement {
	const dialog = document.createElement('dialog');
	dialog.style.cssText = `background: ${colour}; border: 0; padding: 0; width: ${size}px; height: ${size}px`;
	document.body.append(dialog);
	cleanUps.push(() => {
		dialog.remove();
	});
	return dialog;
}

describe('a dialog and full screen', () => {
	it('RC8: opened just before full screen begins, it is drawn above it', async () => {
		const dialog = plainDialog('rgb(255, 0, 255)', 200);
		await enterFullScreen(() => {
			cleanUps.push(showOnTop(dialog));
		});
		expect(await drawnAt(dialog)).toEqual([255, 0, 255]);
	});

	it('RC9: the prompt keeps what was typed and the focus, and stays unanswered', async () => {
		await render(ConfirmDialog);
		let answers = 0;
		void askWhoIsThere({ ask: 'code', message: 'Open the desktop.', error: undefined }).then(() => {
			answers += 1;
		});
		const box = page.getByLabelText('Code from your authenticator app');
		await box.fill('123');
		// A key press may ask for full screen, as a tap may, and leaves the focus in the box.
		const element = box.element();
		if (!(element instanceof HTMLInputElement)) throw new Error('no box');
		const stage = document.createElement('div');
		document.body.append(stage);
		cleanUps.push(() => {
			stage.remove();
		});
		element.addEventListener('keydown', () => void stage.requestFullscreen(), { once: true });
		await userEvent.keyboard('4');
		await expect.poll(() => document.fullscreenElement).toBe(stage);
		await userEvent.keyboard('56');
		await expect.element(box).toHaveValue('123456');
		expect(document.activeElement).toBe(element);
		expect(answers).toBe(0);
	});

	it('RC10: two open dialogs keep their order, and a closed one stays closed', async () => {
		const under = plainDialog('rgb(255, 0, 0)', 300);
		const over = plainDialog('rgb(0, 255, 0)', 100);
		const closed = plainDialog('rgb(0, 0, 255)', 300);
		await enterFullScreen(() => {
			cleanUps.push(showOnTop(under));
			cleanUps.push(showOnTop(over));
			showOnTop(closed)();
		});
		expect(await drawnAt(over)).toEqual([0, 255, 0]);
		expect(closed.open).toBe(false);
	});
});

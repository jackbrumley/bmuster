import '../../app.css';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createRawSnippet } from 'svelte';
import { render } from 'vitest-browser-svelte';
import { confirmAction, confirmation } from './confirm-action.svelte.ts';
import ConfirmDialog from './confirm-dialog.svelte';
import Modal from './modal.svelte';
import ToastHost from './toast-host.svelte';
import { showToast, toasts } from './toast.svelte.ts';

// Every modal: the ends stay, the middle scrolls, and toasts show over it (SPEC-ADMIN-GUIDANCE AG7, AG8).

afterEach(() => {
	toasts.list = [];
	if (confirmation.current.kind === 'asking') confirmation.current.answer({ kind: 'no' });
});

const html = (markup: string) => createRawSnippet(() => ({ render: () => markup }));

function showLongModal() {
	return render(Modal, {
		open: true,
		title: 'Edit provider',
		onclose: vi.fn(),
		children: html(
			'<div style="height: 2000px">Many settings<p id="last">The last setting</p></div>'
		),
		footer: html('<button type="button">Save</button>')
	});
}

/** Whether the middle of the element is what the person sees and taps there. */
function onTop(element: Element): boolean {
	const box = element.getBoundingClientRect();
	const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
	return hit !== null && element.contains(hit);
}

/** The one element between the title and the buttons that scrolls. */
function scrollerIn(dialog: Element): Element {
	const found = [...dialog.querySelectorAll('*')].filter(
		(element) => getComputedStyle(element).overflowY === 'auto'
	);
	expect(found).toHaveLength(1);
	const [scroller] = found;
	if (scroller === undefined) throw new Error('nothing scrolls');
	return scroller;
}

describe('every modal (AG7)', () => {
	it('AG7: the title, Close and the footer stay in view while the body scrolls', async () => {
		await page.viewport(360, 480);
		const screen = await showLongModal();
		const dialog = screen.getByRole('dialog').element();
		const body = scrollerIn(dialog);
		expect(body.scrollHeight).toBeGreaterThan(body.clientHeight);
		for (const top of [0, body.scrollHeight]) {
			body.scrollTo(0, top);
			expect(onTop(screen.getByRole('heading', { name: 'Edit provider' }).element())).toBe(true);
			expect(onTop(screen.getByRole('button', { name: 'Close' }).element())).toBe(true);
			expect(onTop(screen.getByRole('button', { name: 'Save' }).element())).toBe(true);
		}
		expect(body.scrollTop).toBeGreaterThan(0);
		expect(dialog.scrollHeight).toBe(dialog.clientHeight);
	});

	it('AG7: another title starts at the top again', async () => {
		await page.viewport(360, 480);
		const screen = await showLongModal();
		const body = scrollerIn(screen.getByRole('dialog').element());
		body.scrollTo(0, 500);
		await screen.rerender({ title: 'Edit Authentik' });
		await expect.poll(() => body.scrollTop).toBe(0);
	});

	it('AG7: a closed modal takes no room', async () => {
		const screen = await showLongModal();
		await screen.rerender({ open: false });
		await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
	});

	it('AG7: the confirmation dialog keeps its question and buttons in view too', async () => {
		await page.viewport(360, 320);
		const screen = await render(ConfirmDialog);
		void confirmAction({
			title: 'Delete it?',
			message: 'What this does, at length. '.repeat(40),
			confirmLabel: 'Delete'
		});
		const dialog = screen.getByRole('dialog', { name: 'Delete it?' });
		await expect.element(dialog).toBeVisible();
		const body = scrollerIn(dialog.element());
		body.scrollTo(0, body.scrollHeight);
		expect(body.scrollTop).toBeGreaterThan(0);
		expect(onTop(screen.getByRole('heading', { name: 'Delete it?' }).element())).toBe(true);
		expect(onTop(screen.getByRole('button', { name: 'Delete' }).element())).toBe(true);
	});
});

describe('toasts over a modal (AG8)', () => {
	it('AG8: a toast is drawn over an open modal, and one after it too', async () => {
		await page.viewport(360, 480);
		await render(ToastHost);
		await showLongModal();
		for (const message of ['It is saved.', 'So is this.']) {
			showToast(message, 'success');
			const toast = page.getByText(message);
			await expect.element(toast).toBeVisible();
			// What the browser draws over an open modal is in its top layer, opened after the modal.
			await expect.poll(() => toast.element().closest(':popover-open')).not.toBeNull();
		}
		toasts.list = [];
		await expect.poll(() => document.querySelector(':popover-open')).toBeNull();
	});
});

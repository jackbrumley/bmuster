import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { z } from 'zod';
import { confirmAction, confirmation } from '#lib/ui/confirm-action.svelte.ts';
import ConfirmDialog from '#lib/ui/confirm-dialog.svelte';
import { apiRequest } from './api-client.ts';

/** The one place a page's request asks who is there and carries on (SPEC-RECHECK A5, A6). */

type Sent = { url: string; body: unknown };

/** Answers each request with the next reply, the last one over and over. */
function serverSays(...replies: { status: number; json: unknown }[]): Sent[] {
	const sent: Sent[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string, init: RequestInit) => {
			sent.push({ url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
			const reply = replies[Math.min(sent.length, replies.length) - 1];
			return Promise.resolve(Response.json(reply?.json, { status: reply?.status ?? 500 }));
		})
	);
	return sent;
}

const asks = (ask: string, answer: string, message = 'Say who you are.') => ({
	status: 403,
	json: { message, recheck: { ask, answer } }
});
const DONE = { status: 200, json: { done: true } };

const change = () =>
	apiRequest({
		method: 'DELETE',
		url: '/api/thing',
		body: undefined,
		reply: z.object({ done: z.literal(true) })
	});
const open = (url: string) =>
	apiRequest({ method: 'GET', url, body: undefined, reply: z.object({ done: z.literal(true) }) });

/** Its label also reads out why the last answer was wrong. */
const password = () => dialog().getByLabelText(/^Your password/);
const dialog = () => page.getByRole('dialog', { name: 'Is it still you?' });

afterEach(() => {
	if (confirmation.current.kind === 'asking') confirmation.current.answer({ kind: 'no' });
});

describe('RC6: a request the server wants proof for', () => {
	it('RC6: a change goes again with the answer in it; a wrong one asks again, saying why', async () => {
		await render(ConfirmDialog);
		const sent = serverSays(
			asks('password', 'with-request'),
			asks('password', 'with-request', 'That password is not right.'),
			DONE
		);
		const result = change();
		await expect.element(dialog().getByText('Say who you are.')).toBeVisible();
		await password().fill('wrong');
		await userEvent.keyboard('{Enter}');
		await expect.element(dialog().getByText('That password is not right.')).toBeVisible();
		await expect.element(dialog().getByText('Say who you are.')).toBeVisible();
		await password().fill('right');
		await dialog().getByRole('button', { name: 'Continue' }).click();
		expect(await result).toEqual({ ok: true, data: { done: true } });
		expect(sent.map((call) => call.body)).toEqual([
			undefined,
			{ recheck: { kind: 'password', password: 'wrong' } },
			{ recheck: { kind: 'password', password: 'right' } }
		]);
	});

	it('RC6: with two-factor on it asks for a code', async () => {
		await render(ConfirmDialog);
		const sent = serverSays(asks('code', 'with-request'), DONE);
		const result = change();
		await dialog().getByLabelText('Code from your authenticator app').fill('123456');
		await userEvent.keyboard('{Enter}');
		expect((await result).ok).toBe(true);
		expect(sent.at(-1)?.body).toEqual({ recheck: { kind: 'code', code: '123456' } });
	});

	it('RC6: cancelling sends nothing more and gives the page the reason', async () => {
		await render(ConfirmDialog);
		const sent = serverSays(asks('password', 'with-request'));
		const result = change();
		await dialog().getByRole('button', { name: 'Cancel' }).click();
		expect(await result).toEqual({ ok: false, status: 403, message: 'Say who you are.' });
		expect(sent).toHaveLength(1);
	});

	it('RC6: someone with nothing to type is told, not asked', async () => {
		await render(ConfirmDialog);
		serverSays(asks('sign-in-again', 'first', 'Sign out and sign in again.'));
		expect(await change()).toMatchObject({ ok: false, message: 'Sign out and sign in again.' });
		await expect.element(dialog()).not.toBeInTheDocument();
	});

	it('RC6: opening several things at once asks once, then sends them all again', async () => {
		await render(ConfirmDialog);
		const sent = serverSays(
			asks('password', 'first'),
			asks('password', 'first'),
			{ status: 200, json: { confirmed: true } },
			DONE
		);
		const results = Promise.all([open('/api/a'), open('/api/b')]);
		await password().fill('right');
		await userEvent.keyboard('{Enter}');
		expect((await results).map((result) => result.ok)).toEqual([true, true]);
		expect(sent.map((call) => call.url).slice(0, 3)).toEqual([
			'/api/a',
			'/api/b',
			'/api/account/recheck'
		]);
		expect(sent).toHaveLength(5);
	});

	it('RC6: paused after too many wrong answers, it stops asking', async () => {
		await render(ConfirmDialog);
		serverSays(asks('password', 'first'), { status: 429, json: { message: 'Wait a while.' } });
		const result = open('/api/a');
		await password().fill('wrong');
		await userEvent.keyboard('{Enter}');
		expect(await result).toEqual({ ok: false, status: 429, message: 'Wait a while.' });
	});

	it('RC6: it waits for a question already on the screen', async () => {
		await render(ConfirmDialog);
		serverSays(asks('password', 'with-request'), DONE);
		const first = confirmAction({ title: 'Delete it?', message: 'Gone.', confirmLabel: 'Delete' });
		const result = change();
		await page.getByRole('button', { name: 'Delete' }).click();
		expect(await first).toBe(true);
		await password().fill('right');
		await userEvent.keyboard('{Enter}');
		expect((await result).ok).toBe(true);
	});
});

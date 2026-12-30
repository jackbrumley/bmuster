import '../../../../app.css';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { TrustedProxiesView } from '#lib/domain/settings/trusted-proxies.ts';
import ConfirmDialog from '#lib/ui/confirm-dialog.svelte';
import TrustedProxies from './trusted-proxies.svelte';

const refreshAll = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('$app/navigation', () => ({ refreshAll }));

const DIRECT: TrustedProxiesView = {
	trusted: [],
	you: { address: '192.0.2.10', claim: { kind: 'none' } }
};
const UNKNOWN: TrustedProxiesView = {
	trusted: [],
	you: {
		address: '172.18.0.2',
		claim: { kind: 'claimed', address: '198.51.100.7', by: 'connection' }
	}
};
const NEXT: TrustedProxiesView = {
	trusted: ['172.18.0.0/16'],
	you: {
		address: '198.51.100.7',
		claim: { kind: 'claimed', address: '203.0.113.9', by: 'trusted-proxy' }
	}
};

/** The server's answers, in turn; and what was sent. */
function server(...answers: { status: number; body: unknown }[]) {
	const sent: { method: string; body: unknown }[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string, init: RequestInit) => {
			expect(url).toBe('/api/settings/trusted-proxies');
			sent.push({
				method: init.method ?? '',
				body: JSON.parse(typeof init.body === 'string' ? init.body : 'null')
			});
			const answer = answers.shift() ?? { status: 200, body: { proxies: [] } };
			return Promise.resolve(Response.json(answer.body, { status: answer.status }));
		})
	);
	return sent;
}

const ASKS = {
	status: 403,
	body: {
		message: 'This change needs to know it is you. Type your password to make it.',
		recheck: { ask: 'password', answer: 'with-request' }
	}
};

async function panel(proxies: TrustedProxiesView) {
	await render(ConfirmDialog);
	return render(TrustedProxies, { proxies });
}

beforeEach(() => {
	refreshAll.mockClear();
});

describe('the Trusted proxies panel (SPEC-PROXY rule 6)', () => {
	it('PX6: shows the address recorded for you now, and nothing to trust for a direct visit', async () => {
		const screen = await panel(DIRECT);
		await expect.element(screen.getByText('192.0.2.10')).toBeVisible();
		await expect.element(screen.getByText('No proxies are trusted.')).toBeVisible();
		await expect
			.element(screen.getByRole('button', { name: 'Trust this proxy' }))
			.not.toBeInTheDocument();
	});

	it('PX6: Trust this proxy asks who you are, sends the proxy’s address and refreshes', async () => {
		const sent = server(ASKS, { status: 200, body: { proxies: ['172.18.0.2'] } });
		const screen = await panel(UNKNOWN);
		await expect.element(screen.getByText('198.51.100.7').first()).toBeVisible();
		await screen.getByRole('button', { name: 'Trust this proxy' }).click();
		await screen.getByLabelText(/password/i).fill('correct horse battery');
		await screen.getByRole('button', { name: 'Continue' }).click();
		await expect.poll(() => refreshAll.mock.calls.length).toBe(1);
		expect(sent).toEqual([
			{ method: 'POST', body: { proxy: '172.18.0.2' } },
			{
				method: 'POST',
				body: {
					proxy: '172.18.0.2',
					recheck: { kind: 'password', password: 'correct horse battery' }
				}
			}
		]);
	});

	it('PX6: offers the next proxy in the chain once the first is trusted', async () => {
		const sent = server();
		const screen = await panel(NEXT);
		await expect.element(screen.getByText('172.18.0.0/16', { exact: true })).toBeVisible();
		await expect
			.element(screen.getByText('Not your address? It may be another proxy'))
			.toBeVisible();
		await screen.getByRole('button', { name: 'Trust this proxy' }).click();
		await expect.poll(() => sent).toEqual([{ method: 'POST', body: { proxy: '198.51.100.7' } }]);
	});

	it('PX6: Remove is confirmed first', async () => {
		const sent = server();
		const screen = await panel(NEXT);
		const remove = screen.getByRole('button', { name: 'Remove 172.18.0.0/16' });
		await remove.click();
		await screen.getByRole('button', { name: 'Cancel' }).click();
		expect(sent).toEqual([]);
		await remove.click();
		await screen.getByRole('button', { name: 'Stop trusting it' }).click();
		await expect.poll(() => sent).toEqual([{ method: 'DELETE', body: { proxy: '172.18.0.0/16' } }]);
	});

	it.each([
		['proxy.example.com', /Type an IP address or a range/],
		['10.0.0.0/8', /That range is too wide/],
		['172.18.0.9', /172.18.0.0\/16 in the list already covers this/]
	])('PX7: %s is refused under the field and never sent', async (typed, reason) => {
		const sent = server();
		const screen = await panel(NEXT);
		const field = screen.getByRole('textbox', { name: /Address or range/ });
		await field.fill(typed);
		await screen.getByRole('button', { name: 'Add' }).click();
		await expect.element(screen.getByText(reason)).toBeVisible();
		await expect.element(field).toHaveAttribute('aria-invalid', 'true');
		expect(sent).toEqual([]);
	});

	it('PX7: the server’s own refusal shows under the field too; a good entry empties it', async () => {
		const sent = server(
			{ status: 400, body: { message: '10.0.0.2 is already in the list.' } },
			{ status: 200, body: { proxies: ['10.0.0.2'] } }
		);
		const screen = await panel(DIRECT);
		const field = screen.getByRole('textbox', { name: /Address or range/ });
		await field.fill(' ::ffff:10.0.0.2 ');
		await screen.getByRole('button', { name: 'Add' }).click();
		await expect.element(screen.getByText('10.0.0.2 is already in the list.')).toBeVisible();
		await screen.getByRole('button', { name: 'Add' }).click();
		await expect.element(field).toHaveValue('');
		expect(sent[1]).toEqual({ method: 'POST', body: { proxy: '10.0.0.2' } });
	});
});

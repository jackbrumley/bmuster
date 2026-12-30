import '../../../../app.css';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { LogForwardingView } from '#lib/domain/security/log-forwarding.ts';
import ConfirmDialog from '#lib/ui/confirm-dialog.svelte';
import LogForwardingPanel from './log-forwarding-panel.svelte';

/** The Log forwarding panel (SPEC-SECURITY-TAB 7). */

const refreshAll = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('$app/navigation', () => ({ refreshAll }));

const OFF: LogForwardingView = {
	enabled: false,
	host: '',
	port: 6514,
	transport: 'tls',
	caPem: null,
	lastSentAtIso: null,
	lastError: null
};
const ON: LogForwardingView = {
	...OFF,
	enabled: true,
	host: 'logs.example.com',
	lastSentAtIso: '2026-12-30T01:02:03.000Z'
};

const ASKS = {
	status: 403,
	body: {
		message: 'This change needs to know it is you. Type your password to make it.',
		recheck: { ask: 'password', answer: 'with-request' }
	}
};

/** The server's answers, in turn; and what was sent. */
function server(...answers: { status: number; body: unknown }[]) {
	const sent: { method: string; url: string; body: unknown }[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string, init: RequestInit) => {
			sent.push({
				method: init.method ?? '',
				url,
				body: JSON.parse(typeof init.body === 'string' ? init.body : 'null')
			});
			const answer = answers.shift() ?? { status: 500, body: {} };
			return Promise.resolve(Response.json(answer.body, { status: answer.status }));
		})
	);
	return sent;
}

async function panel(forwarding: LogForwardingView) {
	await render(ConfirmDialog);
	return render(LogForwardingPanel, { forwarding });
}

beforeEach(() => {
	refreshAll.mockClear();
});

describe('the Log forwarding panel', () => {
	it('ST15: saving asks who you are, then sends every setting', async () => {
		const sent = server(ASKS, { status: 200, body: { forwarding: ON } });
		const screen = await panel(OFF);
		await expect.element(screen.getByText('Off. Nothing is forwarded.')).toBeVisible();
		await screen.getByRole('button', { name: 'On', exact: true }).click();
		await screen.getByRole('textbox', { name: 'Log server' }).fill(' logs.example.com ');
		await screen.getByRole('button', { name: 'Save', exact: true }).click();
		await screen.getByLabelText(/password/i).fill('correct horse battery');
		await screen.getByRole('button', { name: 'Continue' }).click();
		await expect.poll(() => refreshAll.mock.calls.length).toBe(1);
		const settings = {
			enabled: true,
			host: 'logs.example.com',
			port: 6514,
			transport: 'tls',
			caPem: null
		};
		expect(sent).toEqual([
			{ method: 'PUT', url: '/api/settings/log-forwarding', body: settings },
			{
				method: 'PUT',
				url: '/api/settings/log-forwarding',
				body: { ...settings, recheck: { kind: 'password', password: 'correct horse battery' } }
			}
		]);
	});

	it('ST13: TCP and UDP say what they give away, and the usual port follows', async () => {
		const screen = await panel(ON);
		await expect.element(screen.getByText(/Syslog has no receipts/)).toBeVisible();
		await expect.element(screen.getByText(/is not encrypted/)).not.toBeInTheDocument();
		await expect.element(screen.getByRole('textbox', { name: /authority/ })).toBeVisible();
		await screen.getByText('UDP', { exact: true }).click();
		await expect.element(screen.getByText('UDP is not encrypted')).toBeVisible();
		await expect.element(screen.getByText(/Anyone on the way can read the names/)).toBeVisible();
		await expect.element(screen.getByText(/UDP can also lose any entry/)).toBeVisible();
		await expect.element(screen.getByRole('textbox', { name: 'Port' })).toHaveValue('514');
		await expect
			.element(screen.getByRole('textbox', { name: /authority/ }))
			.not.toBeInTheDocument();
		await screen.getByText('TCP', { exact: true }).click();
		await expect.element(screen.getByText('TCP is not encrypted')).toBeVisible();
		await expect.element(screen.getByText(/UDP can also lose/)).not.toBeInTheDocument();
	});

	it('ST14: shows the last error, and that entries wait', async () => {
		const screen = await panel({ ...ON, lastError: 'logs.example.com port 6514 hung up.' });
		await expect
			.element(screen.getByText(/not getting through: logs.example.com port 6514 hung up\./))
			.toBeVisible();
		await expect.element(screen.getByText(/Entries wait here/)).toBeVisible();
	});

	it('ST14: Send a test message shows the reason it failed, and waits for a save', async () => {
		const error = 'The certificate is for another name.';
		const sent = server({ status: 200, body: { result: { kind: 'failed', error } } });
		const screen = await panel(ON);
		const button = screen.getByRole('button', { name: 'Send a test message' });
		await button.click();
		await expect.element(screen.getByRole('alert')).toHaveTextContent(`Not sent. ${error}`);
		expect(sent).toEqual([{ method: 'POST', url: '/api/settings/log-forwarding/test', body: {} }]);
		await screen.getByRole('textbox', { name: 'Port' }).fill('6515');
		await expect.element(button).toBeDisabled();
	});

	it.each([
		['Log server', 'logs.example.com:514', /without a port/],
		['Port', 'abc', /Enter a port from 1 to 65535/],
		['Your own authority’s certificate', 'hello', /Paste a certificate in PEM form/]
	])('ST13: %s "%s" is refused under the field and never sent', async (label, typed, reason) => {
		const sent = server();
		const screen = await panel(ON);
		const field = screen.getByRole('textbox', { name: new RegExp(`^${label}`) });
		await field.fill(typed);
		await screen.getByRole('button', { name: 'Save', exact: true }).click();
		await expect.element(screen.getByText(reason)).toBeVisible();
		await expect.element(field).toHaveAttribute('aria-invalid', 'true');
		expect(sent).toEqual([]);
	});
});

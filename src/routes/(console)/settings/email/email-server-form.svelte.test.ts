import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import {
	PASSWORD_NEEDED_AGAIN,
	type EmailDelivery,
	type EmailSettingsView
} from '#lib/domain/settings/email-settings-definitions.ts';
import EmailServerForm from './email-server-form.svelte';

vi.mock('$app/navigation', () => ({ refreshAll: () => Promise.resolve() }));

const SAVED: EmailSettingsView = {
	enabled: true,
	fromName: 'BMuster',
	fromAddress: 'bmuster@example.test',
	consoleUrl: 'https://bmuster.test',
	smtpHost: 'mail.example.test',
	smtpPort: 587,
	smtpSecurity: 'starttls',
	smtpUsername: 'mailer',
	password: { kind: 'set' }
};

describe('the saved password stays with its server (SPEC-SECURITY-HARDENING A1)', () => {
	it('SH1: a changed server asks for the password under its field, and sends nothing', async () => {
		const fetched = vi.fn(() => Promise.resolve(Response.json({ settings: SAVED })));
		vi.stubGlobal('fetch', fetched);
		const screen = await render(EmailServerForm, {
			settings: SAVED,
			readiness: { kind: 'ready' },
			delivery: { kind: 'working' },
			machines: []
		});
		await screen.getByLabelText('SMTP server').fill('mail.other.test');
		await screen.getByRole('button', { name: /^Save/ }).click();
		await expect.element(screen.getByText(PASSWORD_NEEDED_AGAIN)).toBeVisible();
		expect(fetched).not.toHaveBeenCalled();

		await screen.getByLabelText(/^Password/).fill('typed again');
		await screen.getByRole('button', { name: /^Save/ }).click();
		await expect.poll(() => fetched.mock.calls.length).toBe(1);
	});
});

describe('what the page says about email (SPEC-ADMIN-SAFETY part 5)', () => {
	const show = (delivery: EmailDelivery) =>
		render(EmailServerForm, {
			settings: SAVED,
			readiness: { kind: 'ready' },
			delivery,
			machines: [{ name: 'Desk', host: 'old.example.test' }]
		});

	it('AS9: not tested yet, the reason of a failure, or on', async () => {
		const untested = await show({ kind: 'untested' });
		await expect.element(untested.getByText(/Not tested yet/)).toBeVisible();
		await untested.unmount();
		const failed = await show({
			kind: 'failed',
			atIso: '2026-11-20T03:00:00.000Z',
			error: 'relay denied'
		});
		await expect.element(failed.getByText(/last email failed .*relay denied/)).toBeVisible();
		await failed.unmount();
		const working = await show({ kind: 'working' });
		await expect.element(working.getByText(/^On. Emails are sent/)).toBeVisible();
	});

	it('AS13: a new console address names the machines that stay on another one', async () => {
		const screen = await show({ kind: 'working' });
		expect(screen.getByText(/Keep the old address working/).elements()).toHaveLength(0);
		await screen.getByLabelText('Console address').fill('https://new.example.test');
		await expect
			.element(screen.getByText(/Keep the old address working for: Desk \(old\.example\.test\)/))
			.toBeVisible();
	});
});

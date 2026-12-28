import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import {
	PASSWORD_NEEDED_AGAIN,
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
			readiness: { kind: 'ready' }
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

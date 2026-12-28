import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import LoginPage from './+page.svelte';

describe('sign-in page (SPEC-JOIN)', () => {
	it('J14: links to /join for someone enrolling a computer', async () => {
		const screen = await render(LoginPage, {
			params: {},
			data: {
				signedIn: false,
				providers: [],
				returnTo: '/',
				timedOut: false,
				canResetByEmail: false
			},
			form: null
		});
		const link = screen.getByRole('link', { name: 'Enrol this computer with a code' });
		await expect.element(link).toBeVisible();
		expect(link.element().getAttribute('href')).toBe('/join');
	});

	it('S20: "Continue with" is a link, not a form, so form-action never has to allow the provider', async () => {
		const id = '0b6f9d3e-4c1a-4f2b-9a51-7d0e2c3b4a59';
		const screen = await render(LoginPage, {
			params: {},
			data: {
				signedIn: false,
				providers: [{ id, name: 'Authentik', kind: 'authentik' }],
				returnTo: '/machines?tab=all',
				timedOut: false,
				canResetByEmail: false
			},
			form: null
		});
		const link = screen.getByRole('link', { name: 'Continue with Authentik' });
		await expect.element(link).toBeVisible();
		expect(link.element().getAttribute('href')).toBe(
			`/auth/oidc/${id}/start?returnTo=${encodeURIComponent('/machines?tab=all')}`
		);
		expect(link.element().closest('form')).toBeNull();
	});

	it('PS7: Keep me signed in is off by default, and goes with a password and with "Continue with"', async () => {
		const id = '0b6f9d3e-4c1a-4f2b-9a51-7d0e2c3b4a59';
		const screen = await render(LoginPage, {
			params: {},
			data: {
				signedIn: false,
				providers: [{ id, name: 'Authentik', kind: 'authentik' }],
				returnTo: '/',
				timedOut: false,
				canResetByEmail: false
			},
			form: null
		});
		const box = screen.getByRole('checkbox', { name: 'Keep me signed in on this device' });
		const link = screen.getByRole('link', { name: 'Continue with Authentik' });
		const posted = () => {
			const form = document.querySelector('form');
			if (form === null) throw new Error('no form');
			return new FormData(form).get('remember');
		};
		await expect.element(box).not.toBeChecked();
		expect(posted()).toBe('');
		await box.click();
		await expect
			.element(link)
			.toHaveAttribute('href', `/auth/oidc/${id}/start?returnTo=%2F&remember=1`);
		expect(posted()).toBe('1');
	});
});

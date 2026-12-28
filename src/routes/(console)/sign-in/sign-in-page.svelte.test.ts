import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { SECRET_NEEDED_AGAIN } from '#lib/domain/auth/identity-provider.ts';
import { CONSOLE } from '../phone-overflow-harness.ts';
import SignInPage from './+page.svelte';

vi.mock('$app/navigation', () => ({ refreshAll: () => Promise.resolve() }));

const PROVIDER = {
	id: '11111111-1111-4111-8111-111111111111',
	name: 'Authentik',
	kind: 'authentik' as const,
	issuer: 'https://auth.example.test/',
	clientId: 'bmuster',
	hasClientSecret: true,
	scopes: ['openid'],
	newPeople: 'invited' as const,
	enabled: true,
	createdIso: '2026-11-01T00:00:00Z'
};

describe('the saved client secret stays with its provider (SPEC-SECURITY-HARDENING A1)', () => {
	it('SH1: a changed issuer asks for the secret under its field, and sends nothing', async () => {
		const fetched = vi.fn(() => Promise.resolve(Response.json({ provider: PROVIDER })));
		vi.stubGlobal('fetch', fetched);
		const screen = await render(SignInPage, {
			params: {},
			form: undefined,
			data: { ...CONSOLE, providers: [PROVIDER] }
		});
		await screen.getByRole('button', { name: /Authentik/ }).click();
		await screen.getByLabelText(/^Issuer/).fill('https://login.other.test/');
		await screen.getByRole('button', { name: 'Save' }).click();
		await expect.element(screen.getByText(SECRET_NEEDED_AGAIN)).toBeVisible();
		expect(fetched).not.toHaveBeenCalled();

		await screen.getByLabelText(/^Client secret/).fill('typed again');
		await screen.getByRole('button', { name: 'Save' }).click();
		await expect.poll(() => fetched.mock.calls.length).toBe(1);
	});
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { SECRET_NEEDED_AGAIN } from '#lib/domain/auth/identity-provider.ts';
import { confirmation } from '#lib/ui/confirm-action.svelte.ts';
import { toasts } from '#lib/ui/toast.svelte.ts';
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

afterEach(() => {
	toasts.list = [];
	if (confirmation.current.kind === 'asking') confirmation.current.answer({ kind: 'no' });
});

function show(providers: (typeof PROVIDER)[], onlyWayIn: Record<string, string[]> = {}) {
	return render(SignInPage, {
		params: {},
		form: undefined,
		data: { ...CONSOLE, providers, onlyWayIn }
	});
}

describe('the saved client secret stays with its provider (SPEC-SECURITY-HARDENING A1)', () => {
	it('SH1: a changed issuer asks for the secret under its field, and sends nothing', async () => {
		const fetched = vi.fn(() => Promise.resolve(Response.json({ provider: PROVIDER })));
		vi.stubGlobal('fetch', fetched);
		const screen = await show([PROVIDER]);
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

describe('saving and deleting a provider (SPEC-ADMIN-GUIDANCE AG9)', () => {
	it('AG9: saving a change closes the modal and says it is saved', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(() => Promise.resolve(Response.json({ provider: PROVIDER })))
		);
		const screen = await show([PROVIDER]);
		await screen.getByRole('button', { name: /Authentik/ }).click();
		await screen.getByRole('button', { name: 'Save' }).click();
		await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
		expect(toasts.list.map((toast) => toast.message)).toEqual(['Authentik is saved.']);
	});

	it('AG9: a change that is not saved stays open and says why', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(() => Promise.resolve(Response.json({ message: 'Not that one.' }, { status: 400 })))
		);
		const screen = await show([PROVIDER]);
		await screen.getByRole('button', { name: /Authentik/ }).click();
		await screen.getByRole('button', { name: 'Save' }).click();
		await expect.element(screen.getByRole('alert')).toHaveTextContent('Not that one.');
		expect(toasts.list).toEqual([]);
	});

	it('AG9: a new provider stays open and shows the redirect URI to register', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(() => Promise.resolve(Response.json({ provider: PROVIDER })))
		);
		// The page has the new provider once it has loaded again.
		const screen = await show([]);
		await screen.getByRole('button', { name: 'Add provider' }).click();
		await screen.getByRole('button', { name: 'Save' }).click();
		await expect.poll(() => toasts.list.length).toBe(1);
		await screen.rerender({ data: { ...CONSOLE, providers: [PROVIDER], onlyWayIn: {} } });
		await expect.element(screen.getByRole('heading', { name: 'Edit Authentik' })).toBeVisible();
		await expect
			.element(screen.getByText('Redirect URI to register with the provider'))
			.toBeVisible();
	});

	it('AG9: Delete is red, and sends nothing until it is confirmed', async () => {
		const fetched = vi.fn(() => Promise.resolve(Response.json({ deleted: true })));
		vi.stubGlobal('fetch', fetched);
		const screen = await show([PROVIDER]);
		await screen.getByRole('button', { name: /Authentik/ }).click();
		const remove = screen.getByRole('button', { name: 'Delete' });
		await expect.element(remove).toHaveClass(/danger/);
		await remove.click();
		await expect.poll(() => confirmation.current.kind).toBe('asking');
		expect(fetched).not.toHaveBeenCalled();
		if (confirmation.current.kind === 'asking') {
			confirmation.current.answer({ kind: 'yes', recheck: { kind: 'none' } });
		}
		await expect.element(screen.getByRole('dialog')).not.toBeInTheDocument();
		expect(toasts.list.map((toast) => toast.message)).toEqual(['Authentik is deleted.']);
	});
});

describe('people whose only way in is the provider (SPEC-ADMIN-SAFETY part 3)', () => {
	const messageAsked = () =>
		confirmation.current.kind === 'asking' ? confirmation.current.options.message : '';

	it('AS7: turning it off names them first, and sends nothing until it is confirmed', async () => {
		const fetched = vi.fn(() => Promise.resolve(Response.json({ provider: PROVIDER })));
		vi.stubGlobal('fetch', fetched);
		const screen = await show([PROVIDER], { [PROVIDER.id]: ['Priya N', 'Sam T'] });
		await screen.getByRole('button', { name: /Authentik/ }).click();
		await screen.getByRole('button', { name: 'Off', exact: true }).click();
		await screen.getByRole('button', { name: 'Save' }).click();
		await expect.poll(messageAsked).toContain('Priya N, Sam T');
		expect(fetched).not.toHaveBeenCalled();
		if (confirmation.current.kind === 'asking') {
			confirmation.current.answer({ kind: 'yes', recheck: { kind: 'none' } });
		}
		await expect.poll(() => fetched.mock.calls.length).toBe(1);
	});

	it('AS7: turning it off asks nothing when everyone has another way in; deleting names nobody', async () => {
		const fetched = vi.fn(() => Promise.resolve(Response.json({ provider: PROVIDER })));
		vi.stubGlobal('fetch', fetched);
		const screen = await show([PROVIDER], { [PROVIDER.id]: [] });
		await screen.getByRole('button', { name: /Authentik/ }).click();
		await screen.getByRole('button', { name: 'Delete' }).click();
		await expect.poll(messageAsked).toMatch(/Their accounts stay\.$/);
		if (confirmation.current.kind === 'asking') confirmation.current.answer({ kind: 'no' });
		await screen.getByRole('button', { name: 'Off', exact: true }).click();
		await screen.getByRole('button', { name: 'Save' }).click();
		await expect.poll(() => fetched.mock.calls.length).toBe(1);
	});
});

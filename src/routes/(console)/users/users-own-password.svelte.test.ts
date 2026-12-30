import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { UserView } from '#lib/domain/users/user.ts';
import ConfirmDialog from '#lib/ui/confirm-dialog.svelte';
import { toasts } from '#lib/ui/toast.svelte.ts';
import { QUIET_CONSOLE } from '#tests/helpers/quiet-console.ts';
import UsersPage from './+page.svelte';

vi.mock('$app/navigation', () => ({ refreshAll: vi.fn(() => Promise.resolve()) }));

const NOW = Date.parse('2026-11-14T10:00:00Z');
const ME = '11111111-1111-4111-8111-111111111111';
const BEA = '22222222-2222-4222-8222-222222222222';

function person(id: string, name: string, hasPassword: boolean): UserView {
	return {
		id,
		name,
		email: `${name.toLowerCase()}@example.com`,
		role: id === ME ? 'admin' : 'member',
		status: { kind: 'active' },
		hasPassword,
		providerNames: [],
		lastSignIn: { kind: 'at', iso: '2026-11-13T08:00:00.000Z' },
		createdIso: '2026-11-01T00:00:00.000Z'
	};
}

let calls: { method: string; url: string; body: unknown }[] = [];

beforeEach(() => {
	calls = [];
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string, init: RequestInit) => {
			calls.push({
				method: init.method ?? 'GET',
				url,
				body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined
			});
			return Promise.resolve(Response.json({ user: person(ME, 'Ada', true) }));
		})
	);
});

function show(
	myPassword: boolean,
	users = [person(ME, 'Ada', myPassword), person(BEA, 'Bea', true)]
) {
	return render(UsersPage, {
		params: {},
		form: undefined,
		data: {
			user: { id: ME, name: 'Ada', email: 'ada@example.com', role: 'admin' },
			...QUIET_CONSOLE,
			now: NOW,
			me: ME,
			users,
			userGroups: [],
			emailReady: false,
			emailWorks: false,
			providerTwoFactor: false,
			twoFactorOn: {}
		}
	});
}

describe('passwords on the Users page (SPEC-PHONE-SESSIONS part G)', () => {
	it('PS19: your own asks for the current one and is sent as its own action', async () => {
		const screen = await show(true);
		await screen.getByRole('button', { name: /^A Ada/ }).click();
		await screen.getByRole('button', { name: 'Edit' }).click();
		await screen.getByLabelText('Current password').fill('my old password');
		await screen.getByLabelText(/^New password/).fill('my brand new password');
		await screen.getByRole('button', { name: 'Save' }).click();
		await expect
			.poll(() => calls)
			.toEqual([
				{
					method: 'PATCH',
					url: `/api/users/${ME}`,
					body: {
						action: 'set-own-password',
						current: { kind: 'password', password: 'my old password' },
						password: 'my brand new password'
					}
				}
			]);
	});

	it('PS19: with no password yet there is no current one to ask for', async () => {
		const screen = await show(false);
		await screen.getByRole('button', { name: /^A Ada/ }).click();
		await screen.getByRole('button', { name: 'Edit' }).click();
		await expect.element(screen.getByText(/signed in within the last 10 minutes/)).toBeVisible();
		expect(screen.getByLabelText('Current password').elements()).toHaveLength(0);
		await screen.getByLabelText(/^New password/).fill('my brand new password');
		await screen.getByRole('button', { name: 'Save' }).click();
		await expect
			.poll(() => calls.map((call) => call.body))
			.toEqual([
				{
					action: 'set-own-password',
					current: { kind: 'none-set' },
					password: 'my brand new password'
				}
			]);
	});

	it("PS19: a member's is reset as before, with no current one", async () => {
		const screen = await show(true);
		await screen.getByRole('button', { name: /^B Bea/ }).click();
		await screen.getByRole('button', { name: 'Edit' }).click();
		expect(screen.getByLabelText('Current password').elements()).toHaveLength(0);
		await screen.getByRole('button', { name: 'New password' }).click();
		await screen.getByLabelText(/^New password/).fill('a brand new password');
		await screen.getByRole('button', { name: 'Save' }).click();
		await expect
			.poll(() => calls)
			.toEqual([
				{
					method: 'PATCH',
					url: `/api/users/${BEA}`,
					body: { action: 'set-password', password: 'a brand new password' }
				}
			]);
	});
});

describe('adding a person (SPEC-ADMIN-GUIDANCE AG6)', () => {
	it.each([
		{ seesMachines: false, told: true },
		{ seesMachines: true, told: false }
	])('AG6: with access $seesMachines, says they see no machines: $told', async (asked) => {
		toasts.list = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(() =>
				Promise.resolve(
					Response.json(
						{
							user: person(BEA, 'Bea', false),
							invitation: { kind: 'none' },
							seesMachines: asked.seesMachines
						},
						{ status: 201 }
					)
				)
			)
		);
		const screen = await show(true);
		await screen.getByRole('button', { name: 'Add user' }).click();
		const dialog = screen.getByRole('dialog');
		await dialog.getByLabelText('Name').fill('Bea');
		await dialog.getByLabelText('Email').fill('bea@example.com');
		await dialog.getByRole('button', { name: 'Add user' }).click();
		await expect.element(dialog).not.toBeInTheDocument();
		expect(toasts.list.some(({ message }) => message.includes('sees no machines'))).toBe(
			asked.told
		);
	});
});

describe('how someone signs in, in the Edit form (SPEC-ADMIN-SAFETY part 12)', () => {
	async function edit(name: RegExp, users: UserView[]) {
		await render(ConfirmDialog);
		const screen = await show(true, users);
		await screen.getByRole('button', { name }).click();
		await screen.getByRole('button', { name: 'Edit' }).click();
		return screen;
	}
	const linked = (user: UserView): UserView => ({ ...user, providerNames: ['Microsoft 365'] });

	it('AS17: provider only asks first, then sends that alone', async () => {
		const screen = await edit(/^B Bea/, [
			person(ME, 'Ada', true),
			linked(person(BEA, 'Bea', true))
		]);
		await screen.getByRole('button', { name: 'Provider only' }).click();
		await screen.getByRole('button', { name: 'Save' }).click();
		expect(calls).toEqual([]);
		await screen.getByRole('button', { name: 'Remove password' }).click();
		await expect
			.poll(() => calls.map((call) => call.body))
			.toEqual([{ action: 'use-provider-only' }]);
	});

	it('AS17: a member with no password can be sent a link', async () => {
		const screen = await edit(/^B Bea/, [
			person(ME, 'Ada', true),
			linked(person(BEA, 'Bea', false))
		]);
		expect(screen.getByRole('button', { name: 'Provider only' }).elements()).toHaveLength(0);
		await screen.getByRole('button', { name: 'Send a link' }).click();
		await screen.getByRole('button', { name: 'Save' }).click();
		await expect
			.poll(() => calls.map((call) => call.url))
			.toEqual([`/api/users/${BEA}/invitation`]);
	});

	it('AS17: your own is offered only with a provider linked, and another admin’s never', async () => {
		const other = { ...linked(person(BEA, 'Bea', true)), role: 'admin' as const };
		const screen = await edit(/^A Ada/, [person(ME, 'Ada', true), other]);
		expect(screen.getByRole('button', { name: 'Provider only' }).elements()).toHaveLength(0);
		await screen.getByRole('button', { name: 'Cancel' }).click();
		await screen.getByRole('button', { name: 'Close' }).first().click();
		await screen.getByRole('button', { name: /^B Bea/ }).click();
		await screen.getByRole('button', { name: 'Edit' }).click();
		await expect
			.element(screen.getByText(/Admins change how they sign in themselves/))
			.toBeVisible();
		expect(screen.getByRole('button', { name: 'Provider only' }).elements()).toHaveLength(0);
	});
});

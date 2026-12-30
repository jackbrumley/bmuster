import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { UserGroupView } from '#lib/domain/access/access.ts';
import type { UserView } from '#lib/domain/users/user.ts';
import { confirmation } from '#lib/ui/confirm-action.svelte.ts';
import { QUIET_CONSOLE } from '#tests/helpers/quiet-console.ts';
import UsersPage from './+page.svelte';

vi.mock('$app/navigation', () => ({ refreshAll: vi.fn(() => Promise.resolve()) }));

const ME = '11111111-1111-4111-8111-111111111111';
const BEA = '22222222-2222-4222-8222-222222222222';
const SUPPORT = '33333333-3333-4333-8333-333333333333';
const OFFICE = '44444444-4444-4444-8444-444444444444';

function person(id: string, name: string): UserView {
	return {
		id,
		name,
		email: `${name.toLowerCase()}@example.com`,
		role: 'admin',
		status: { kind: 'active' },
		hasPassword: true,
		providerNames: [],
		lastSignIn: { kind: 'never' },
		createdIso: '2026-11-01T00:00:00.000Z'
	};
}

function group(id: string, name: string): UserGroupView {
	return { id, name, description: '', memberIds: [] };
}

let bodies: unknown[] = [];

beforeEach(() => {
	bodies = [];
	if (confirmation.current.kind === 'asking') confirmation.current.answer({ kind: 'no' });
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string, init: RequestInit) => {
			bodies.push(typeof init.body === 'string' ? JSON.parse(init.body) : undefined);
			return Promise.resolve(
				Response.json(
					url === '/api/users'
						? { user: person(BEA, 'Bea'), invitation: { kind: 'none' }, seesMachines: true }
						: { user: person(ME, 'Ada') }
				)
			);
		})
	);
});

function show() {
	return render(UsersPage, {
		params: {},
		form: undefined,
		data: {
			user: { id: ME, name: 'Ada', email: 'ada@example.com', role: 'admin' },
			...QUIET_CONSOLE,
			now: Date.parse('2026-11-14T10:00:00Z'),
			me: ME,
			users: [person(ME, 'Ada'), person(BEA, 'Bea')],
			userGroups: [group(SUPPORT, 'Support'), group(OFFICE, 'Office')],
			emailReady: false,
			emailWorks: false,
			providerTwoFactor: false,
			twoFactorOn: {}
		}
	});
}

describe('groups when adding a user (SPEC-ADMIN-SAFETY part 10)', () => {
	it('AS14: the chosen groups go with the new user, in one request', async () => {
		const screen = await show();
		await screen.getByRole('button', { name: 'Add user' }).click();
		const dialog = screen.getByRole('dialog', { name: 'Add a user' });
		await dialog.getByLabelText('Name').fill('Bea');
		await dialog.getByLabelText('Email').fill('bea@example.com');
		await dialog.getByLabelText('Office').click();
		await dialog.getByRole('button', { name: 'Add user' }).click();
		await expect
			.poll(() => bodies)
			.toEqual([
				{
					name: 'Bea',
					email: 'bea@example.com',
					role: 'member',
					signIn: { kind: 'invite' },
					userGroupIds: [OFFICE]
				}
			]);
	});

	it('AS14: the choice starts empty each time', async () => {
		const screen = await show();
		await screen.getByRole('button', { name: 'Add user' }).click();
		const dialog = screen.getByRole('dialog', { name: 'Add a user' });
		await dialog.getByLabelText('Office').click();
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await screen.getByRole('button', { name: 'Add user' }).click();
		await expect.element(dialog.getByLabelText('Office')).not.toBeChecked();
	});
});

describe('your own admin role (SPEC-ADMIN-SAFETY part 6)', () => {
	async function makeMember(who: RegExp) {
		const screen = await show();
		await screen.getByRole('button', { name: who }).click();
		await screen.getByRole('button', { name: 'Edit' }).click();
		await screen.getByRole('button', { name: 'Member', exact: true }).click();
		await screen.getByRole('button', { name: 'Save' }).click();
	}

	it('AS10: removing it asks first, and No sends nothing', async () => {
		await makeMember(/^A Ada/);
		await expect.poll(() => confirmation.current.kind).toBe('asking');
		if (confirmation.current.kind !== 'asking') throw new Error('not asking');
		expect(confirmation.current.options.message).toContain('Only another admin can give it back');
		expect(bodies).toEqual([]);
		confirmation.current.answer({ kind: 'no' });
		await expect.poll(() => confirmation.current.kind).toBe('none');
		expect(bodies).toEqual([]);
	});

	it('AS10: Yes sends it', async () => {
		await makeMember(/^A Ada/);
		await expect.poll(() => confirmation.current.kind).toBe('asking');
		if (confirmation.current.kind !== 'asking') throw new Error('not asking');
		confirmation.current.answer({ kind: 'yes', recheck: { kind: 'none' } });
		await expect.poll(() => bodies).toEqual([{ action: 'set-role', role: 'member' }]);
	});

	it("AS10: another person's role changes without the question", async () => {
		await makeMember(/^B Bea/);
		await expect.poll(() => bodies).toEqual([{ action: 'set-role', role: 'member' }]);
	});
});

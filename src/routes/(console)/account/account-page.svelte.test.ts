import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { GrantView } from '#lib/domain/mcp/mcp.ts';
import { confirmation } from '#lib/ui/confirm-action.svelte.ts';
import ConfirmDialog from '#lib/ui/confirm-dialog.svelte';
import AccountPage from './+page.svelte';
import { leaveFor } from './leave-for.ts';
import LinkProviders from './link-providers.svelte';
import OtherSessionsPanel from './other-sessions-panel.svelte';

vi.mock('$app/navigation', () => ({ refreshAll: () => Promise.resolve() }));
// Leaving for the provider would take the test page away.
vi.mock('./leave-for.ts', () => ({ leaveFor: vi.fn() }));

const GRANT_ID = '44444444-4444-4444-8444-444444444444';
const NOW = Date.parse('2026-11-14T10:00:00.000Z');

const GRANT: GrantView = {
	id: GRANT_ID,
	assistant: { name: 'Claude Code', identity: { kind: 'verified', host: 'claude.ai' } },
	userName: 'Jack Brumley',
	createdIso: '2026-11-10T10:00:00.000Z',
	lastUsed: { kind: 'used', atIso: '2026-11-14T09:58:00.000Z', ip: '198.51.100.7' },
	active: true
};

const calls: { method: string; url: string }[] = [];

beforeEach(() => {
	calls.length = 0;
	if (confirmation.current.kind === 'asking') confirmation.current.answer({ kind: 'no' });
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string, init: RequestInit) => {
			calls.push({ method: init.method ?? 'GET', url });
			return Promise.resolve(
				Response.json(url === '/api/account/other-sessions' ? { ended: 2 } : { disconnected: true })
			);
		})
	);
});

function renderAccount(grants: GrantView[]) {
	return render(AccountPage, {
		params: {},
		form: undefined,
		data: {
			user: { id: 'u', name: 'Jack Brumley', email: 'jack@example.com', role: 'member' },
			localNetworkMode: false,
			serverUpdate: null,
			runCommands: false,
			assistant: { kind: 'connected', name: 'Claude Code' },
			approvals: { kind: 'hidden' },
			securityAlerts: [],
			unknownProxy: null,
			hosting: null,
			backups: null,
			signedIn: true,
			now: NOW,
			hasPassword: true,
			signIn: ['Password'],
			connect: 'on',
			serverUrl: 'https://bmuster.example.com/mcp',
			grants,
			origin: 'https://bmuster.example.com',
			twoFactor: { kind: 'off', required: false },
			otherSessions: 0,
			linkable: []
		}
	});
}

describe('the Account page (SPEC-MCP M10)', () => {
	it('M10: lists connected assistants: client, verified or not, connected on, last used and address', async () => {
		const screen = await renderAccount([GRANT]);
		await expect.element(screen.getByText('Jack Brumley', { exact: true })).toBeVisible();
		await expect.element(screen.getByText('Claude Code', { exact: false }).first()).toBeVisible();
		await expect.element(screen.getByText('Verified: claude.ai')).toBeVisible();
		await expect.element(screen.getByText(/from 198\.51\.100\.7/)).toBeVisible();
		await expect.element(screen.getByText('Active now')).toBeVisible();
	});

	it('M10: Disconnect asks first, then ends the grant', async () => {
		const screen = await renderAccount([GRANT]);
		await screen.getByRole('button', { name: 'Disconnect' }).click();
		await expect.poll(() => confirmation.current.kind).toBe('asking');
		expect(calls).toEqual([]);
		if (confirmation.current.kind === 'asking') {
			confirmation.current.answer({ kind: 'yes', recheck: { kind: 'none' } });
		}
		await expect
			.poll(() => calls)
			.toEqual([{ method: 'DELETE', url: `/api/mcp/grants/${GRANT_ID}` }]);
	});

	it('M10: says when nothing is connected, and how to connect one', async () => {
		const screen = await renderAccount([]);
		await expect.element(screen.getByText('No AI assistant is connected.')).toBeVisible();
		await expect.element(screen.getByText('https://bmuster.example.com/mcp')).toBeVisible();
	});
});

describe('signing out everywhere else on the Account page (SPEC-SIGN-IN S21)', () => {
	it('S21: says how many other sessions there are, asks first (leaving AI assistants alone), then ends them', async () => {
		const screen = await render(OtherSessionsPanel, { others: 2 });
		await expect
			.element(screen.getByText('You are also signed in on 2 other browsers or devices.'))
			.toBeVisible();
		await screen.getByRole('button', { name: 'Sign out everywhere else' }).click();
		await expect.poll(() => confirmation.current.kind).toBe('asking');
		expect(calls).toEqual([]);
		if (confirmation.current.kind === 'asking') {
			expect(confirmation.current.options.message).toContain('This browser stays signed in');
			expect(confirmation.current.options.message).toContain('AI assistants');
			confirmation.current.answer({ kind: 'yes', recheck: { kind: 'none' } });
		}
		await expect
			.poll(() => calls)
			.toEqual([{ method: 'DELETE', url: '/api/account/other-sessions' }]);
	});

	it('S21: with no other session, says so and has nothing to end', async () => {
		const screen = await render(OtherSessionsPanel, { others: 0 });
		await expect.element(screen.getByText('Only this browser is signed in.')).toBeVisible();
		await expect
			.element(screen.getByRole('button', { name: 'Sign out everywhere else' }))
			.toBeDisabled();
	});
});

describe('linking a provider on the Account page (SPEC-PHONE-SESSIONS part G)', () => {
	const PROVIDER = { id: '55555555-5555-4555-8555-555555555555', name: 'Microsoft 365' };
	const AT_PROVIDER = 'https://login.example.com/authorize?state=abc';

	function stubLink(reply: () => Response) {
		const sent: { url: string; method: string | undefined; body: unknown }[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn((url: string, init: RequestInit) => {
				sent.push({
					url,
					method: init.method,
					body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined
				});
				return Promise.resolve(reply());
			})
		);
		return sent;
	}

	it('PS21: one Link button per provider not linked yet, and no panel without one', async () => {
		const screen = await render(LinkProviders, {
			providers: [PROVIDER, { id: GRANT_ID, name: 'Authentik' }]
		});
		await expect.element(screen.getByRole('button', { name: 'Link Microsoft 365' })).toBeVisible();
		await expect.element(screen.getByRole('button', { name: 'Link Authentik' })).toBeVisible();
		await screen.unmount();
		const account = await renderAccount([]);
		expect(account.getByRole('button', { name: /^Link / }).elements()).toEqual([]);
	});

	it('PS21: after a recent sign-in, posts and leaves for the provider', async () => {
		const sent = stubLink(() => Response.json({ authorizationUrl: AT_PROVIDER }));
		const screen = await render(LinkProviders, {
			providers: [PROVIDER]
		});
		await screen.getByRole('button', { name: 'Link Microsoft 365' }).click();
		await expect.poll(() => vi.mocked(leaveFor).mock.calls).toEqual([[AT_PROVIDER]]);
		expect(sent).toEqual([
			{
				url: `/api/account/providers/${PROVIDER.id}/link`,
				method: 'POST',
				body: { recheck: { kind: 'none' } }
			}
		]);
	});

	it('PS21, RC6: asks for the password when the server wants it, then carries on', async () => {
		let right = false;
		const sent = stubLink(() =>
			right
				? Response.json({ authorizationUrl: AT_PROVIDER })
				: Response.json(
						{
							message: 'You signed in more than 10 minutes ago. Type your password to link it.',
							recheck: { ask: 'password', answer: 'with-request' }
						},
						{ status: 403 }
					)
		);
		await render(ConfirmDialog);
		const screen = await render(LinkProviders, { providers: [PROVIDER] });
		await screen.getByRole('button', { name: 'Link Microsoft 365' }).click();
		const dialog = screen.getByRole('dialog', { name: 'Is it still you?' });
		await dialog.getByLabelText('Your password').fill('typed');
		right = true;
		await dialog.getByRole('button', { name: 'Continue' }).click();
		await expect.poll(() => vi.mocked(leaveFor).mock.calls).toEqual([[AT_PROVIDER]]);
		expect(sent.map((call) => call.body)).toEqual([
			{ recheck: { kind: 'none' } },
			{ recheck: { kind: 'password', password: 'typed' } }
		]);
	});
});

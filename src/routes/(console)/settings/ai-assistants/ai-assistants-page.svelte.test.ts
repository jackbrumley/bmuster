import '../../../../app.css';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { confirmation } from '#lib/ui/confirm-action.svelte.ts';
import { CONSOLE } from '../../phone-overflow-harness.ts';
import type { AiAccessView } from '#lib/domain/mcp/mcp.ts';
import AiAssistantsPage from './+page.svelte';

vi.mock('$app/navigation', () => ({ refreshAll: () => Promise.resolve(), goto: vi.fn() }));
vi.mock('$app/state', () => ({
	navigating: { to: null },
	page: {
		url: new URL('https://bmuster.example.com/settings/ai-assistants'),
		route: { id: '/(console)/settings/ai-assistants' },
		params: {},
		status: 200,
		error: null
	}
}));

const GROUP_ID = '15151515-1515-4515-8515-151515151515';

/** SPEC-MCP M41: Settings → AI assistants says which permission an access rule must give. */
describe('Settings → AI assistants (SPEC-MCP M41)', () => {
	it('M41: tells the admin to add an access rule giving AI can view or AI commands', async () => {
		const screen = await render(AiAssistantsPage, {
			params: {},
			form: undefined,
			data: {
				...CONSOLE,
				now: Date.parse('2026-11-14T00:00:00.000Z'),
				settings: { enabled: true, userGroup: { kind: 'group', id: GROUP_ID, name: 'IT' } },
				groups: [{ id: GROUP_ID, name: 'IT' }],
				approvers: { mode: 'requester', group: { kind: 'none' } },
				aiAccess: { kind: 'no-group' },
				unattended: true,
				grants: [],
				serverUrl: 'https://bmuster.example.com/mcp'
			}
		});
		const step = screen.getByText(/Then choose what assistants may reach/);
		await expect.element(step).toBeVisible();
		const text = step.element().textContent;
		expect(text).toContain('AI can view');
		expect(text).toContain('AI commands');
		await expect
			.element(screen.getByRole('link', { name: 'Access rules' }).first())
			.toHaveAttribute('href', '/access');
	});
});

function renderPage(aiAccess: AiAccessView, unattended: boolean) {
	return render(AiAssistantsPage, {
		params: {},
		form: undefined,
		data: {
			...CONSOLE,
			now: Date.parse('2026-11-14T00:00:00.000Z'),
			settings: { enabled: true, userGroup: { kind: 'group', id: GROUP_ID, name: 'IT' } },
			groups: [{ id: GROUP_ID, name: 'IT' }],
			approvers: { mode: 'requester', group: { kind: 'none' } },
			aiAccess,
			unattended,
			grants: [],
			serverUrl: 'https://bmuster.example.com/mcp'
		}
	});
}

/** Records what the page sends. */
function stubSends() {
	const sent: { url: string; body: unknown }[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string, init: RequestInit) => {
			sent.push({ url, body: JSON.parse(typeof init.body === 'string' ? init.body : 'null') });
			return Promise.resolve(
				Response.json(url.endsWith('/ai-access') ? { reach: 'ask' } : { allowed: false })
			);
		})
	);
	return sent;
}

async function confirmYes(): Promise<string> {
	await expect.poll(() => confirmation.current.kind).toBe('asking');
	const current = confirmation.current;
	if (current.kind !== 'asking') throw new Error('not asking');
	current.answer({ kind: 'yes', recheck: { kind: 'none' } });
	return current.options.title;
}

const PAT = { userId: GROUP_ID, name: 'Pat', canView: 12, canAsk: 1 };

describe('what AI can reach (SPEC-MCP M60, M61)', () => {
	it('M61: lists each person with what their assistant reaches, and names a rule on All machines', async () => {
		const screen = await renderPage(
			{
				kind: 'group',
				reach: 'rules',
				people: [PAT],
				allMachinesRule: { kind: 'rule', groupName: 'IT' }
			},
			true
		);
		const list = screen.getByRole('list', { name: 'What each person’s assistant reaches' });
		await expect.element(list.getByText('Pat')).toBeVisible();
		await expect
			.element(list.getByText('Can see 12 machines, can ask to run commands on 1 machine'))
			.toBeVisible();
		await expect.element(screen.getByText('An access rule opens every machine')).toBeVisible();
	});

	it('M60: opening it up is confirmed, then sent; closing it is sent at once', async () => {
		confirmation.current = { kind: 'none' };
		const sent = stubSends();
		const rules = await renderPage(
			{ kind: 'group', reach: 'rules', people: [PAT], allMachinesRule: { kind: 'none' } },
			true
		);
		expect(rules.getByText('An access rule opens every machine').query()).toBeNull();
		await rules
			.getByRole('button', { name: 'Machines each person can see, and ask to run commands' })
			.click();
		expect(await confirmYes()).toBe(
			'Let assistants ask to run commands wherever their person may?'
		);
		await expect.poll(() => sent).toEqual([{ url: '/api/mcp/ai-access', body: { reach: 'ask' } }]);
		await rules.unmount();

		const open = await renderPage(
			{ kind: 'group', reach: 'ask', people: [PAT], allMachinesRule: { kind: 'none' } },
			true
		);
		await open.getByRole('button', { name: 'Only machines I choose with access rules' }).click();
		await expect.poll(() => sent.length).toBe(2);
		expect(sent[1]).toEqual({ url: '/api/mcp/ai-access', body: { reach: 'rules' } });
	});

	it('M60: nothing to choose until a group may connect', async () => {
		const screen = await renderPage({ kind: 'no-group' }, true);
		await expect
			.element(screen.getByText('Choose who may connect an AI assistant first.'))
			.toBeVisible();
	});
});

describe('the server switch (SPEC-SAVED-COMMANDS SC21)', () => {
	it('SC21: Allow AI to run saved commands without approval shows the saved choice, saved when changed', async () => {
		const sent = stubSends();
		const screen = await renderPage({ kind: 'no-group' }, true);
		const control = screen.getByRole('group', {
			name: 'Allow AI to run saved commands without approval'
		});
		await expect
			.element(control.getByRole('button', { name: 'On' }))
			.toHaveAttribute('aria-pressed', 'true');
		await control.getByRole('button', { name: 'Off' }).click();
		await expect
			.poll(() => sent)
			.toEqual([{ url: '/api/mcp/unattended', body: { allowed: false } }]);
	});
});

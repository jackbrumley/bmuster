import { createRawSnippet } from 'svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { ApprovalSummary } from '#lib/domain/commands/assistant-runs.ts';
import { LIVE_EVENT } from '#lib/schemas/commands/approvals.ts';
import ShellFrame from '#lib/shell/shell-frame.svelte';
import { FakeEventSource, feed } from '#tests/helpers/fake-event-source.ts';
import ApprovalsPage from './+page.svelte';

const refreshPage = vi.hoisted(() => vi.fn());
vi.mock('#lib/runes/page-refresh.ts', () => ({ refreshPage, holdRefresh: vi.fn() }));

const NOW = Date.parse('2026-11-14T12:00:00.000Z');
const MEMBER = {
	id: 'm',
	name: 'Jack Brumley',
	email: 'jack@example.com',
	role: 'member'
} as const;

function request(
	runId: string,
	machineNames: string[],
	firstLine: string
): Extract<ApprovalSummary, { kind: 'command' }> {
	return {
		kind: 'command',
		runId,
		requestedBy: 'Jack Brumley',
		assistant: 'Claude Code',
		heldRule: null,
		machineNames,
		firstLine,
		requestedIso: new Date(NOW - 60_000).toISOString(),
		expiresIso: new Date(NOW + 9 * 60_000).toISOString()
	};
}

const NEWER = request('22222222-2222-4222-8222-222222222222', ['mint'], 'systemctl status restic');
const OLDER = request('11111111-1111-4111-8111-111111111111', ['reception', 'office'], 'df -h');

function data(approvals: ApprovalSummary[]) {
	return {
		user: MEMBER,
		localNetworkMode: false,
		serverUpdate: null,
		runCommands: true,
		assistant: { kind: 'none' as const },
		approvals: { kind: 'shown' as const, pending: approvals.length, newest: null },
		securityAlerts: [],
		unknownProxy: null,
		hosting: null,
		backups: null,
		signedIn: true,
		now: NOW,
		requests: approvals
	};
}

beforeEach(async () => {
	refreshPage.mockClear();
	FakeEventSource.opened = [];
	vi.stubGlobal('EventSource', FakeEventSource);
	await page.viewport(1280, 800);
});

describe('the Approvals page (SPEC-MCP M26)', () => {
	it('M26: lists requests newest first; each opens its approval card', async () => {
		const screen = await render(ApprovalsPage, {
			params: {},
			form: undefined,
			data: data([NEWER, OLDER])
		});
		const links = screen
			.getByRole('list', { name: 'Requests waiting for approval, newest first' })
			.getByRole('link');
		await expect.element(links.first()).toBeVisible();
		const first = links.first().element().textContent;
		expect(first).toContain('mint');
		expect(first).toContain('systemctl status restic');
		expect(first).toContain('Jack Brumley via Claude Code');
		await expect.element(links.first()).toHaveAttribute('href', `/commands/${NEWER.runId}`);
		expect(links.nth(1).element().textContent).toContain('reception and office');
	});

	it('M54: a clean-up request shows its items and total, and opens its own card', async () => {
		const cleanUp: ApprovalSummary = {
			kind: 'clean-up',
			requestId: '33333333-3333-4333-8333-333333333333',
			requestedBy: 'Jack Brumley',
			assistant: 'Claude Code',
			machineNames: ['mint'],
			items: 'Package downloads and Crash dumps',
			total: '2.1 GB',
			requestedIso: new Date(NOW - 30_000).toISOString(),
			expiresIso: new Date(NOW + 9 * 60_000).toISOString()
		};
		const screen = await render(ApprovalsPage, {
			params: {},
			form: undefined,
			data: data([cleanUp, NEWER])
		});
		const first = screen
			.getByRole('list', { name: 'Requests waiting for approval, newest first' })
			.getByRole('link')
			.first();
		await expect.element(first).toBeVisible();
		expect(first.element().textContent.replace(/\s+/gu, ' ')).toContain(
			'Clean up Package downloads and Crash dumps (2.1 GB)'
		);
		await expect
			.element(first)
			.toHaveAttribute('href', '/approvals/clean-ups/33333333-3333-4333-8333-333333333333');
	});

	it('M26: nothing waiting shows an empty state', async () => {
		const screen = await render(ApprovalsPage, { params: {}, form: undefined, data: data([]) });
		await expect.element(screen.getByText('Nothing is waiting for your approval.')).toBeVisible();
	});

	it('M26: a new request shows a notice with Review and the count in the navigation, live', async () => {
		const children = createRawSnippet(() => ({ render: () => '<p>Page</p>' }));
		const screen = await render(ShellFrame, {
			user: MEMBER,
			localNetworkMode: false,
			runCommands: true,
			assistant: { kind: 'none' },
			approvals: { kind: 'shown', pending: 0, newest: null },
			children
		});
		const nav = screen.getByRole('navigation', { name: 'Main' }).first();
		await expect.element(nav.getByRole('link', { name: 'Approvals' })).toBeVisible();
		await expect
			.poll(() => FakeEventSource.opened.map((source) => source.url))
			.toEqual(['/api/live']);
		feed().send(LIVE_EVENT, { kind: 'changed' });
		await expect.poll(() => refreshPage.mock.calls.length).toBeGreaterThan(0);
		// Count and notice are the server's own, loaded again: never one the browser keeps.
		await screen.rerender({ approvals: { kind: 'shown', pending: 1, newest: NEWER } });
		await expect.element(nav.getByLabelText('1 waiting')).toBeVisible();
		const notice = screen.getByText('Claude Code wants to run a command on mint');
		await expect.element(notice).toBeVisible();
		await expect
			.element(screen.getByRole('link', { name: 'Review' }))
			.toHaveAttribute('href', `/commands/${NEWER.runId}`);
		// Decided by a colleague.
		await screen.rerender({ approvals: { kind: 'shown', pending: 0, newest: null } });
		await expect.element(notice).not.toBeInTheDocument();
		// Dismissed here: only that one.
		await screen.rerender({ approvals: { kind: 'shown', pending: 1, newest: NEWER } });
		await screen.getByRole('button', { name: 'Dismiss' }).click();
		await expect.element(notice).not.toBeInTheDocument();
		await screen.rerender({ approvals: { kind: 'shown', pending: 2, newest: OLDER } });
		await expect.element(screen.getByRole('link', { name: 'Review' })).toBeVisible();
	});

	it('M26: people who may not approve have no Approvals, and their pages still follow changes', async () => {
		const children = createRawSnippet(() => ({ render: () => '<p>Page</p>' }));
		const screen = await render(ShellFrame, {
			user: MEMBER,
			localNetworkMode: false,
			runCommands: false,
			assistant: { kind: 'none' },
			approvals: { kind: 'hidden' },
			children
		});
		await expect.element(screen.getByText('Page')).toBeVisible();
		expect(screen.getByRole('link', { name: 'Approvals' }).query()).toBeNull();
		await expect
			.poll(() => FakeEventSource.opened.map((source) => source.url))
			.toEqual(['/api/live']);
	});

	it('M26: the page reloads its list when a request arrives or is decided', async () => {
		await render(ApprovalsPage, { params: {}, form: undefined, data: data([NEWER]) });
		const children = createRawSnippet(() => ({ render: () => '<p>Frame</p>' }));
		await render(ShellFrame, {
			user: MEMBER,
			localNetworkMode: false,
			runCommands: true,
			assistant: { kind: 'none' },
			approvals: { kind: 'shown', pending: 1, newest: null },
			children
		});
		await expect.poll(() => FakeEventSource.opened.length).toBe(1);
		feed().send(LIVE_EVENT, { kind: 'changed' });
		await expect.poll(() => refreshPage.mock.calls.length).toBe(1);
	});
});

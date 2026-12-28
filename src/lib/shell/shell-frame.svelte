<script lang="ts">
	import { onMount, type Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { IconCertificate, IconDots, IconPlugConnected } from '@tabler/icons-svelte-runes';
	import type { ApprovalsNav } from '#lib/domain/commands/assistant-runs.ts';
	import type { AssistantStatus } from '#lib/domain/mcp/mcp.ts';
	import { connectLive, live } from '#lib/runes/live-events.svelte.ts';
	import type { ConsoleUser } from '#lib/domain/users/user.ts';
	import ConfirmDialog from '#lib/ui/confirm-dialog.svelte';
	import Logo from '#lib/ui/logo.svelte';
	import ToastHost from '#lib/ui/toast-host.svelte';
	import ApprovalNotice from './approval-notice.svelte';
	import { adminNav, isCurrent, mainNav } from './console-nav.ts';
	import SignedInUser from './signed-in-user.svelte';

	/**
	 * The console frame: a sidebar on wide screens, a bottom tab bar on phones.
	 * Every console page renders inside it; it owns the safe-area padding, the
	 * shared confirmation dialog and the toasts. In local network mode every
	 * page carries a banner (SPEC-INSTALL-OPTIONS L3).
	 */
	let {
		user,
		localNetworkMode,
		runCommands,
		assistant,
		approvals,
		children
	}: {
		user: ConsoleUser;
		localNetworkMode: boolean;
		/** The person may run commands somewhere: the Commands tab shows (SPEC-COMMANDS C20). */
		runCommands: boolean;
		/** An AI assistant used as this person in the last 10 minutes (SPEC-MCP M15). */
		assistant: AssistantStatus;
		/** Approvals in the navigation, for people who may approve AI commands (SPEC-MCP M26). */
		approvals: ApprovalsNav;
		children: Snippet;
	} = $props();

	/** The count as loaded, then as the live channel reports it. */
	const approvalsNow = $derived<ApprovalsNav>(
		approvals.kind === 'shown'
			? { kind: 'shown', pending: live.pending ?? approvals.pending }
			: approvals
	);
	const main = $derived(mainNav(user.role, runCommands, approvalsNow));

	/** M26: people who may approve hear of each request live, in every open tab. */
	onMount(() => {
		if (approvals.kind !== 'shown') {
			return undefined;
		}
		live.pending = null;
		return connectLive(resolve('/api/live'));
	});
	const admin = $derived(adminNav(user.role));
	const moreHref = resolve('/(console)/more');
	const moreCurrent = $derived(
		page.url.pathname.startsWith(moreHref) ||
			admin.some((item) => isCurrent(page.url.pathname, item.route))
	);
</script>

<div class="frame">
	<aside class="sidebar">
		<a class="brand" href={resolve('/(console)')}>
			<Logo size={32} />
			<span class="wordmark">BMuster</span>
		</a>
		<nav aria-label="Main">
			{#each main as item (item.route)}
				<a
					class="nav-link"
					href={resolve(item.route)}
					aria-current={isCurrent(page.url.pathname, item.route) ? 'page' : undefined}
				>
					<item.icon size={20} stroke={1.75} />
					{item.label}
					{#if item.badge > 0}
						<span class="badge" aria-label="{item.badge} waiting">{item.badge}</span>
					{/if}
				</a>
			{/each}
		</nav>
		{#if admin.length > 0}
			<nav aria-label="Administration">
				<p class="nav-heading">Administration</p>
				{#each admin as item (item.route)}
					<a
						class="nav-link"
						href={resolve(item.route)}
						aria-current={isCurrent(page.url.pathname, item.route) ? 'page' : undefined}
					>
						<item.icon size={20} stroke={1.75} />
						{item.label}
					</a>
				{/each}
			</nav>
		{/if}
		<div class="sidebar-foot">
			<SignedInUser {user} />
		</div>
	</aside>

	<main class="content">
		{#if localNetworkMode}
			<p class="mode-banner" role="status">
				<IconCertificate size={16} stroke={1.75} />
				Local network mode: self-signed certificate
			</p>
		{/if}
		{#if assistant.kind === 'connected'}
			<a class="assistant-banner" href={resolve('/(console)/account')}>
				<IconPlugConnected size={16} stroke={1.75} />
				<span>{assistant.name} is connected as you</span>
			</a>
		{/if}
		{@render children()}
	</main>

	<nav class="tabbar" aria-label="Main">
		{#each main as item (item.route)}
			<a
				class="tab"
				href={resolve(item.route)}
				aria-current={isCurrent(page.url.pathname, item.route) ? 'page' : undefined}
			>
				<span class="tab-icon">
					<item.icon size={22} stroke={1.75} />
					{#if item.badge > 0}
						<span class="badge dot" aria-label="{item.badge} waiting">{item.badge}</span>
					{/if}
				</span>
				<span>{item.tabLabel}</span>
			</a>
		{/each}
		<a class="tab" href={moreHref} aria-current={moreCurrent ? 'page' : undefined}>
			<IconDots size={22} stroke={1.75} />
			<span>More</span>
		</a>
	</nav>

	<ConfirmDialog />
	<ToastHost />
	{#if approvals.kind === 'shown'}
		<ApprovalNotice />
	{/if}
</div>

<style>
	.frame {
		min-height: 100dvh;
		padding-top: var(--safe-top);
		padding-left: var(--safe-left);
		padding-right: var(--safe-right);
	}

	.sidebar {
		display: none;
	}

	/*
	 * Every console page is the same width and lays its blocks (header,
	 * panels, lists) out with the same gap, so a page adds no outer margins
	 * of its own.
	 */
	.content {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		align-content: start;
		gap: var(--gap-section);
		width: 100%;
		max-width: var(--content-max);
		margin: 0 auto;
		padding: var(--space-4) var(--page-gutter)
			calc(var(--tabbar-height) + var(--safe-bottom) + var(--space-6));
	}

	.mode-banner {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-1) var(--space-3);
		border-radius: var(--radius-pill);
		background: var(--warning-bg);
		color: var(--warning);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
	}

	.assistant-banner {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-width: 0;
		padding: var(--space-1) var(--space-3);
		border-radius: var(--radius-pill);
		background: var(--brand-tint);
		color: var(--brand);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		overflow-wrap: anywhere;
	}

	.tabbar {
		position: fixed;
		left: 0;
		right: 0;
		bottom: 0;
		z-index: 10;
		display: grid;
		grid-auto-columns: 1fr;
		grid-auto-flow: column;
		height: calc(var(--tabbar-height) + var(--safe-bottom));
		padding-bottom: var(--safe-bottom);
		background: var(--surface-elevated);
		box-shadow: var(--shadow-bar);
	}

	.tab {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: var(--space-1);
		color: var(--muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
		text-align: center;
	}

	.tab[aria-current='page'] {
		color: var(--brand);
	}

	.tab-icon {
		position: relative;
		display: inline-flex;
	}

	.badge {
		min-width: 20px;
		margin-left: auto;
		padding: 0 var(--space-1);
		border-radius: var(--radius-pill);
		background: var(--danger);
		color: var(--brand-contrast);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		line-height: 20px;
		text-align: center;
		font-variant-numeric: tabular-nums;
	}

	.badge.dot {
		position: absolute;
		top: -6px;
		left: 14px;
		margin-left: 0;
	}

	@media (min-width: 900px) {
		.frame {
			display: grid;
			grid-template-columns: var(--sidebar-width) 1fr;
		}

		.sidebar {
			position: sticky;
			top: 0;
			display: flex;
			flex-direction: column;
			gap: var(--space-6);
			height: 100dvh;
			padding: var(--space-6) var(--space-4) var(--space-4);
			border-right: 1px solid var(--border);
			background: var(--surface-elevated);
		}

		.content {
			padding: var(--space-8);
		}

		.tabbar {
			display: none;
		}
	}

	.brand {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: 0 var(--space-2);
	}

	.wordmark {
		font-size: var(--text-lg);
		font-weight: var(--weight-bold);
	}

	nav {
		display: grid;
		gap: var(--space-1);
	}

	.nav-heading {
		padding: 0 var(--space-3) var(--space-1);
		color: var(--muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
		text-transform: uppercase;
		letter-spacing: var(--tracking-caps);
	}

	.nav-link {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-pill);
		color: var(--text-soft);
		font-weight: var(--weight-medium);
	}

	.nav-link:hover {
		background: var(--surface-muted);
	}

	.nav-link[aria-current='page'] {
		background: var(--brand-tint);
		color: var(--brand);
	}

	.sidebar-foot {
		min-width: 0;
		margin-top: auto;
		padding-top: var(--space-4);
		border-top: 1px solid var(--border);
	}
</style>

<script lang="ts">
	import { ServerClock } from '#lib/runes/server-clock.svelte.ts';
	import { IconChecklist } from '@tabler/icons-svelte-runes';
	import {
		approvalId,
		machineNamesText,
		type ApprovalSummary
	} from '#lib/domain/commands/assistant-runs.ts';
	import { approvalHref } from '#lib/shell/approval-href.ts';
	import EmptyState from '#lib/ui/empty-state.svelte';
	import ListCard from '#lib/ui/list-card.svelte';
	import ListRow from '#lib/ui/list-row.svelte';
	import PageHeader from '#lib/ui/page-header.svelte';
	import { formatRelative } from '#lib/utils/format.ts';
	import type { PageProps } from './$types';

	/**
	 * Approvals (SPEC-MCP M26): AI assistants' requests waiting for this person's decision, commands
	 * and clean-ups (M54), newest first, kept current by the console's live channel. Each opens its
	 * approval card.
	 */
	let { data }: PageProps = $props();
	const clock = new ServerClock(() => data.now);

	function whoAsked(request: ApprovalSummary): string {
		if (request.kind === 'file-action') {
			return `${request.requestedBy} · held by ${request.heldRule}`;
		}
		const via = request.assistant === null ? '' : ` via ${request.assistant}`;
		const rule =
			request.kind === 'command' && request.heldRule !== null
				? ` · held by ${request.heldRule}`
				: '';
		return `${request.requestedBy}${via}${rule}`;
	}
</script>

<PageHeader
	title="Approvals"
	summary="What AI assistants ask to run or clean up, and risky actions a rule holds for another admin. Nothing happens until a person approves it; a request expires after 10 minutes."
	actions={undefined}
/>

{#if data.requests.length === 0}
	<EmptyState
		icon={IconChecklist}
		title="Nothing is waiting for your approval."
		detail="When an AI assistant asks for something, or a rule holds a risky action, and you may approve it, it appears here and you get a notice."
		children={undefined}
	/>
{:else}
	<ListCard
		heading={undefined}
		actions={undefined}
		label="Requests waiting for approval, newest first"
		items={data.requests}
		key={(request: ApprovalSummary) => approvalId(request)}
		empty="Nothing is waiting for your approval."
	>
		{#snippet row(request: ApprovalSummary)}
			<ListRow action={{ kind: 'link', href: approvalHref(request) }} align="start" dimmed={false}>
				<span class="request">
					<span class="machines">{machineNamesText(request.machineNames)}</span>
					{#if request.kind === 'command'}
						<code class="command">{request.firstLine}</code>
					{:else if request.kind === 'file-action'}
						<span class="cleanup">{request.description}</span>
					{:else}
						<span class="cleanup">Clean up {request.items} ({request.total})</span>
					{/if}
					<span class="meta">
						{whoAsked(request)} · {formatRelative(request.requestedIso, clock.now)}
					</span>
				</span>
			</ListRow>
		{/snippet}
	</ListCard>
{/if}

<style>
	.request {
		display: grid;
		gap: var(--space-1);
		min-width: 0;
	}

	.machines {
		font-weight: var(--weight-semibold);
		overflow-wrap: anywhere;
	}

	.command {
		font-family: var(--font-mono);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}

	.cleanup {
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}

	.meta {
		color: var(--muted);
		font-size: var(--text-xs);
		overflow-wrap: anywhere;
	}
</style>

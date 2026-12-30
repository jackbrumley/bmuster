<script lang="ts">
	import { resolve } from '$app/paths';
	import { IconAlertTriangle, IconCircleCheck } from '@tabler/icons-svelte-runes';
	import {
		statusSummary,
		type StatusItem,
		type StatusLink
	} from '#lib/domain/security/security-status.ts';
	import { RECOVERY_ANCHOR } from '#lib/domain/settings/recovery.ts';
	import ListCard from '#lib/ui/list-card.svelte';
	import ListRow from '#lib/ui/list-row.svelte';

	/** What needs attention, then what is fine, each with where to change it (ST2). */
	let { items }: { items: readonly StatusItem[] } = $props();

	type Place = {
		route:
			| '/(console)/settings/security'
			| '/(console)/users'
			| '/(console)/settings/email'
			| '/(console)/settings';
		hash: string;
	};

	function placeOf(link: StatusLink): Place {
		switch (link.to) {
			case 'here':
				return { route: '/(console)/settings/security', hash: `#${link.anchor}` };
			case 'users':
				return { route: '/(console)/users', hash: '' };
			case 'email':
				return { route: '/(console)/settings/email', hash: '' };
			case 'recovery':
				return { route: '/(console)/settings', hash: `#${RECOVERY_ANCHOR}` };
		}
	}
</script>

{#snippet summary()}
	<span class="summary">{statusSummary(items)}</span>
{/snippet}

{#snippet statusRow(item: StatusItem)}
	{@const place = placeOf(item.link)}
	<ListRow action={{ kind: 'static' }} align="start" dimmed={false}>
		{#if item.state === 'attention'}
			<span class="icon attention" role="img" aria-label="Needs attention">
				<IconAlertTriangle size={20} />
			</span>
		{:else}
			<span class="icon good" role="img" aria-label="Fine"><IconCircleCheck size={20} /></span>
		{/if}
		<div class="body">
			<h3>{item.title}</h3>
			<p>{item.detail}</p>
			<a href="{resolve(place.route)}{place.hash}">{item.link.label}</a>
		</div>
	</ListRow>
{/snippet}

<ListCard
	heading="Status"
	actions={summary}
	label="Status"
	{items}
	key={(item: StatusItem) => item.id}
	row={statusRow}
	empty="Nothing to show."
/>

<style>
	.summary {
		color: var(--text-soft);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}

	.icon {
		display: inline-flex;
		flex-shrink: 0;
	}

	.attention {
		color: var(--warning);
	}

	.good {
		color: var(--success);
	}

	.body {
		display: grid;
		flex: 1;
		gap: var(--space-1);
		min-width: 0;
		overflow-wrap: anywhere;
	}

	h3 {
		font-size: var(--text-base);
		font-weight: var(--weight-semibold);
	}

	p {
		color: var(--muted);
		font-size: var(--text-sm);
	}

	a {
		display: inline-flex;
		align-items: center;
		justify-self: start;
		min-height: 40px;
		font-size: var(--text-sm);
		text-decoration: underline;
	}
</style>

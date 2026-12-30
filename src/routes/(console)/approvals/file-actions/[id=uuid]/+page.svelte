<script lang="ts">
	import { resolve } from '$app/paths';
	import { IconChecklist } from '@tabler/icons-svelte-runes';
	import EmptyState from '#lib/ui/empty-state.svelte';
	import PageHeader from '#lib/ui/page-header.svelte';
	import FileActionCard from './file-action-card.svelte';
	import type { PageProps } from './$types';

	/** A held file action while it waits, then how it ended, whoever decided (SPEC-RISKY-ACTIONS). */
	let { data }: PageProps = $props();

	const ENDED = {
		approved: { title: 'This was approved.', detail: 'The person who asked can do it once.' },
		denied: { title: 'This was denied.', detail: 'Nothing happened on the machine.' },
		expired: {
			title: 'This request has ended.',
			detail: 'Nobody decided in time, or the account that asked was paused.'
		}
	} as const;
</script>

{#if data.state === 'waiting'}
	<FileActionCard request={data.request} decide={data.decide} />
{:else}
	<PageHeader
		title="File action"
		summary="Something a risky-action rule held for another admin."
		actions={undefined}
	/>
	<EmptyState
		icon={IconChecklist}
		title={ENDED[data.outcome].title}
		detail={ENDED[data.outcome].detail}
	>
		<a href={resolve('/(console)/approvals')}>Go to Approvals</a>
	</EmptyState>
{/if}

<script lang="ts">
	import { refreshAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { SecurityAlertView } from '#lib/domain/notifications/security-alerts.ts';
	import { alertsDismissedReplySchema } from '#lib/schemas/notifications/security-alerts.ts';
	import Button from '#lib/ui/button.svelte';
	import Notice from '#lib/ui/notice.svelte';
	import { showToast } from '#lib/ui/toast.svelte.ts';
	import { apiRequest } from '#lib/utils/api-client.ts';

	/**
	 * Security changes, and what the server noticed (SPEC-SECURITY-TAB 5), that this admin has not
	 * dismissed (SPEC-SECURITY-HARDENING A9), above every
	 * console page: the newest three, and how many more. Activity has them all.
	 */
	const SHOWN = 3;

	let { alerts }: { alerts: readonly SecurityAlertView[] } = $props();

	let busy = $state(false);

	const newest = $derived(alerts[0]);
	const more = $derived(alerts.length - SHOWN);

	async function dismiss(upToIso: string): Promise<void> {
		busy = true;
		const result = await apiRequest({
			method: 'POST',
			url: resolve('/api/security-alerts/dismiss'),
			body: { upToIso },
			reply: alertsDismissedReplySchema
		});
		if (result.ok) {
			await refreshAll();
		} else {
			showToast(result.message, 'error');
		}
		busy = false;
	}
</script>

{#if newest !== undefined}
	<Notice tone="warning" title={alerts.length === 1 ? 'Security alert' : 'Security alerts'}>
		<ul>
			{#each alerts.slice(0, SHOWN) as change (change.id)}
				<li>
					{change.summary}
					<span class="who">By {change.madeBy}, {new Date(change.atIso).toLocaleString()}</span>
				</li>
			{/each}
		</ul>
		{#if more > 0}<p>And {more} more.</p>{/if}
		<div class="actions">
			<a href={resolve('/(console)/activity')}>Open Activity</a>
			<Button
				variant="secondary"
				size="compact"
				type="button"
				onclick={busy ? undefined : () => void dismiss(newest.atIso)}
			>
				Dismiss
			</Button>
		</div>
	</Notice>
{/if}

<style>
	ul {
		display: grid;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li {
		overflow-wrap: anywhere;
	}

	.who {
		display: block;
		font-size: var(--text-xs);
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-4);
		margin-top: var(--space-3);
	}

	a {
		display: inline-flex;
		align-items: center;
		min-height: 40px;
		color: inherit;
		text-decoration: underline;
	}
</style>

<script lang="ts">
	import { IconAlertTriangle, IconCircleCheck } from '@tabler/icons-svelte-runes';
	import { toasts } from './toast.svelte.ts';

	/**
	 * Shows the toasts. The browser draws an open modal and full screen over the whole page, so the
	 * host is a popover, opened again for each new toast: what opened last is drawn on top.
	 */
	let host = $state<HTMLDivElement | undefined>(undefined);
	const newest = $derived(toasts.list.at(-1)?.id);

	$effect(() => {
		if (host === undefined || newest === undefined) {
			return;
		}
		const shown = host;
		shown.showPopover();
		return () => {
			shown.hidePopover();
		};
	});
</script>

<div bind:this={host} class="host" popover="manual" aria-live="polite">
	{#each toasts.list as toast (toast.id)}
		<p
			class="toast"
			class:error={toast.tone === 'error'}
			role={toast.tone === 'error' ? 'alert' : 'status'}
		>
			{#if toast.tone === 'error'}
				<IconAlertTriangle size={18} />
			{:else}
				<IconCircleCheck size={18} />
			{/if}
			{toast.message}
		</p>
	{/each}
</div>

<style>
	.host {
		/* Over the browser's own popover look; laid out while closed too, so it is always announced. */
		position: fixed;
		top: auto;
		right: auto;
		left: 50%;
		bottom: calc(var(--tabbar-height) + var(--space-4) + var(--safe-bottom));
		z-index: 30;
		display: grid;
		gap: var(--space-2);
		width: min(26rem, calc(100vw - 32px));
		margin: 0;
		padding: 0;
		overflow: visible;
		border: 0;
		background: none;
		transform: translateX(-50%);
		pointer-events: none;
	}

	.toast {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-3) var(--space-4);
		border: 1px solid var(--border);
		border-radius: var(--radius-card);
		background: var(--surface-overlay);
		color: var(--success);
		font-size: var(--text-sm);
		box-shadow: var(--shadow-popover);
	}

	.toast.error {
		color: var(--danger);
	}

	@media (min-width: 900px) {
		.host {
			bottom: calc(var(--space-6) + var(--safe-bottom));
		}
	}
</style>

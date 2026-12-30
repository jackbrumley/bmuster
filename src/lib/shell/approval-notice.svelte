<script module lang="ts">
	import { SvelteSet } from 'svelte/reactivity';

	/** Requests this tab has reviewed or dismissed. Everything else is the server's. */
	const seen = new SvelteSet<string>();
</script>

<script lang="ts">
	import { page } from '$app/state';
	import { IconBell, IconX } from '@tabler/icons-svelte-runes';
	import {
		approvalId,
		approvalText,
		type ApprovalSummary
	} from '#lib/domain/commands/assistant-runs.ts';
	import { approvalHref } from './approval-href.ts';

	/**
	 * The notice of a request that waits (SPEC-MCP M26): a command, a clean-up (M54) or a file
	 * action. Every open console tab of a person who may decide it shows the newest one with
	 * **Review**, which opens its approval card. It goes when it is reviewed or dismissed here, or
	 * decided anywhere: the page's data then no longer has it (SPEC-LIVE).
	 */
	let { newest }: { newest: ApprovalSummary | null } = $props();

	const shown = $derived(
		newest === null || seen.has(approvalId(newest)) || page.url.pathname === approvalHref(newest)
			? null
			: newest
	);
</script>

{#if shown !== null}
	{@const done = () => seen.add(approvalId(shown))}
	<div class="notice" role="status">
		<IconBell size={18} stroke={1.75} />
		<span class="message">{approvalText(shown)}</span>
		<a class="review" href={approvalHref(shown)} onclick={done}>Review</a>
		<button
			type="button"
			class="dismiss"
			data-raw-button="icon"
			aria-label="Dismiss"
			onclick={done}
		>
			<IconX size={18} />
		</button>
	</div>
{/if}

<style>
	.notice {
		position: fixed;
		left: 50%;
		bottom: calc(var(--tabbar-height) + var(--space-4) + var(--safe-bottom));
		z-index: 31;
		display: flex;
		align-items: center;
		gap: var(--space-2);
		width: min(28rem, calc(100vw - 32px));
		padding: var(--space-2) var(--space-2) var(--space-2) var(--space-4);
		border: 1px solid var(--border);
		border-radius: var(--radius-card);
		background: var(--surface-overlay);
		box-shadow: var(--shadow-popover);
		font-size: var(--text-sm);
		transform: translateX(-50%);
	}

	.message {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.review {
		display: inline-flex;
		align-items: center;
		min-height: 40px;
		padding: 0 var(--space-4);
		border-radius: var(--radius-pill);
		background: var(--brand);
		color: var(--brand-contrast);
		font-weight: var(--weight-semibold);
	}

	.dismiss {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 40px;
		height: 40px;
		border: none;
		border-radius: var(--radius-pill);
		background: none;
		color: var(--muted);
		cursor: pointer;
	}

	@media (min-width: 900px) {
		.notice {
			bottom: calc(var(--space-6) + var(--safe-bottom));
		}
	}
</style>

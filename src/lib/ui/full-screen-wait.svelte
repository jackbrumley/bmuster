<script lang="ts">
	import type { Snippet } from 'svelte';
	import LoadingVeil from './loading-veil.svelte';

	/**
	 * A wait that owns the whole screen (SPEC-LOADING): the console's sidebar,
	 * header and tab bar are covered, and only the LoadingVeil's card shows.
	 * For a wait where nothing else on screen can be used, such as the server
	 * restarting into a new version.
	 */
	let {
		title,
		detail,
		children
	}: {
		title: string;
		detail: string | undefined;
		/** Under the card, for a wait that takes too long; undefined for none. */
		children: Snippet | undefined;
	} = $props();
</script>

<div class="screen">
	<LoadingVeil active={true} {title} {detail} children={undefined} />
	{#if children !== undefined}
		<div class="below">{@render children()}</div>
	{/if}
</div>

<style>
	/* Above the shell's bars (z-index 10), below toasts (30). */
	.screen {
		position: fixed;
		top: var(--safe-top);
		right: var(--safe-right);
		bottom: var(--safe-bottom);
		left: var(--safe-left);
		z-index: 20;
		display: grid;
		align-content: center;
		padding: var(--page-gutter);
		background: var(--surface);
		overflow-y: auto;
	}

	.below {
		width: 100%;
		max-width: 560px;
		margin: var(--space-4) auto 0;
	}
</style>

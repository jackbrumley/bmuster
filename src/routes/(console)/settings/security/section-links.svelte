<script lang="ts">
	import { resolve } from '$app/paths';
	import { SECURITY_SECTIONS } from '#lib/domain/security/security-sections.ts';

	/** The parts of this page, so a setting is one press away. */
</script>

<nav aria-label="On this page">
	{#each SECURITY_SECTIONS as section (section.id)}
		<a href="{resolve('/(console)/settings/security')}#{section.id}">{section.title}</a>
	{/each}
</nav>

<style>
	nav {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}

	a {
		display: inline-flex;
		align-items: center;
		min-height: 40px;
		padding: var(--space-2) var(--space-4);
		border: 1px solid var(--border);
		border-radius: var(--radius-pill);
		background: var(--surface-elevated);
		color: var(--text-soft);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
	}

	a:hover {
		background: var(--surface-muted);
	}
</style>

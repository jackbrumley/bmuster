<script lang="ts">
	import { ALWAYS_ON } from '#lib/domain/security/always-on.ts';
	import ListCard from '#lib/ui/list-card.svelte';
	import ListRow from '#lib/ui/list-row.svelte';

	/** The fixed protections: only told, because a switch could only weaken them. */
	type Protection = (typeof ALWAYS_ON)[number];
</script>

{#snippet protectionRow(protection: Protection)}
	<ListRow action={{ kind: 'static' }} align="start" dimmed={false}>
		<div class="body">
			<h3>{protection.title}</h3>
			<p>{protection.detail}</p>
		</div>
	</ListRow>
{/snippet}

<ListCard
	heading="Always on"
	actions={undefined}
	label="Always on"
	items={ALWAYS_ON}
	key={(protection: Protection) => protection.id}
	row={protectionRow}
	empty="Nothing to show."
/>

<style>
	.body {
		flex: 1;
		min-width: 0;
	}

	h3 {
		font-size: var(--text-base);
		font-weight: var(--weight-semibold);
	}

	p {
		color: var(--muted);
		font-size: var(--text-sm);
	}
</style>

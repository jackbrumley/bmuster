<script lang="ts">
	import type { UserGroupView } from '#lib/domain/access/access.ts';
	import Checkbox from '#lib/ui/checkbox.svelte';

	/** The user groups a person is in (SPEC-ACCESS A1), on both the Add and Edit forms. */
	let { groups, chosen = $bindable() }: { groups: readonly UserGroupView[]; chosen: string[] } =
		$props();

	function toggle(id: string, on: boolean): void {
		chosen = groups
			.map((group) => group.id)
			.filter((candidate) => (candidate === id ? on : chosen.includes(candidate)));
	}
</script>

<fieldset>
	<legend>Groups</legend>
	{#if groups.length === 0}
		<p class="hint">No groups yet. Make them on the Groups page.</p>
	{:else}
		{#each groups as group (group.id)}
			<Checkbox
				label={group.name}
				error={undefined}
				bind:checked={
					() => chosen.includes(group.id),
					(on: boolean) => {
						toggle(group.id, on);
					}
				}
			/>
		{/each}
	{/if}
</fieldset>

<style>
	fieldset {
		display: grid;
		margin: 0;
		padding: 0;
		border: none;
	}

	legend {
		padding: 0;
		color: var(--text-soft);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
	}

	.hint {
		color: var(--muted);
		font-size: var(--text-xs);
	}
</style>

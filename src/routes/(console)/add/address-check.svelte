<script lang="ts">
	import { installAddressWarnings, type Hosting } from '#lib/domain/settings/hosting.ts';
	import type { LocalTlsStatus } from '#lib/domain/settings/local-tls.ts';
	import Notice from '#lib/ui/notice.svelte';

	/**
	 * The address the install commands carry, and why it may not work for the machine
	 * (SPEC-ADMIN-GUIDANCE AG4). Shown before any command.
	 */
	let {
		origin,
		hosting,
		localTls
	}: { origin: string; hosting: Hosting | null; localTls: LocalTlsStatus } = $props();

	const warnings = $derived(
		hosting === null ? [] : installAddressWarnings(origin, hosting, localTls)
	);
</script>

<p class="address">Machines will connect to <strong>{origin}</strong></p>
{#if warnings.length > 0}
	<Notice tone="warning" title="This address may not work for the machine">
		{#each warnings as warning (warning)}
			<p>{warning}</p>
		{/each}
	</Notice>
{/if}

<style>
	.address {
		color: var(--text-soft);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}
</style>

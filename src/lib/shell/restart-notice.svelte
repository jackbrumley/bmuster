<script lang="ts">
	import { waitingChange, type Hosting } from '#lib/domain/settings/hosting.ts';
	import CopyField from '#lib/ui/copy-field.svelte';
	import Notice from '#lib/ui/notice.svelte';

	/**
	 * Tells admins, on every page, that a saved change waits for a restart, what it will do and how
	 * to restart this server (SPEC-ADMIN-GUIDANCE AG2). Null for members, who cannot restart it.
	 */
	let { hosting }: { hosting: Hosting | null } = $props();
</script>

{#if hosting !== null && hosting.waiting !== null}
	<Notice tone="warning" title="Restart BMuster to apply a change">
		<p>{waitingChange(hosting.waiting, hosting.arrival)}</p>
		<p>On the server, run:</p>
		<CopyField value={hosting.commands.restart} label="restart command" />
	</Notice>
{/if}

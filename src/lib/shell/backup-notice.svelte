<script lang="ts">
	import type { BackupHealth } from '#lib/domain/settings/backup-health.ts';
	import Notice from '#lib/ui/notice.svelte';

	/**
	 * Tells admins, on every page, that the nightly database copies are not being made
	 * (SPEC-ADMIN-SAFETY part 4). Null for members, who can do nothing about it.
	 */
	let { health }: { health: BackupHealth | null } = $props();

	const when = (iso: string): string => new Date(iso).toLocaleString();
	const newest = (iso: string | null): string =>
		iso === null ? 'There is no copy yet.' : `The newest copy is from ${when(iso)}.`;
</script>

{#if health?.kind === 'failed'}
	<Notice tone="warning" title="The nightly database copy failed">
		<p>{when(health.atIso)}: {health.reason}</p>
		<p>
			{newest(health.newestIso)} Check the free space and permissions of {health.folder} on the server.
			BMuster tries again tonight.
		</p>
	</Notice>
{:else if health?.kind === 'missing'}
	<Notice tone="warning" title="The database has not been copied for two days">
		<p>
			{newest(health.newestIso)} BMuster copies it to {health.folder} every night at {health.time},
			so the server must be on then. BMUSTER_BACKUP_TIME sets another time.
		</p>
	</Notice>
{/if}

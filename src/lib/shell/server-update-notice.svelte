<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { showsUpdateNotice } from '#lib/domain/releases/server-update-notice.ts';
	import type { ServerUpdateView } from '#lib/schemas/releases/server-updates.ts';
	import Notice from '#lib/ui/notice.svelte';
	let { view }: { view: ServerUpdateView | null } = $props();
</script>

{#if showsUpdateNotice(view, page.route.id === '/(console)/updates' ? 'updates' : 'other')}
	<Notice tone="info" title="BMuster {view.release.version} is available">
		<p><a href={resolve('/(console)/updates')}>Review the release and update options</a></p>
	</Notice>
{/if}

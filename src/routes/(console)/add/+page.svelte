<script lang="ts">
	import { dev } from '$app/env';
	import { page } from '$app/state';
	import PageHeader from '#lib/ui/page-header.svelte';
	import AddMachine from './add-machine.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<PageHeader
	title="Add a machine"
	summary="Choose how the agent gets onto the computer, then follow the steps."
	actions={undefined}
/>

<AddMachine
	origin={page.url.origin}
	downloads={data.downloads}
	devServer={dev}
	localTls={data.localTls}
	hosting={data.hosting}
	machineGroups={data.machineGroups}
/>

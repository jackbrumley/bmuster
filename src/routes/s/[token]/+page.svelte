<script lang="ts">
	import GuestPage from './guest-page.svelte';
	import type { PageProps } from './$types';

	/** A share link's guest page (SPEC-SHARE-LINKS): one machine, for a while. */
	let { data }: PageProps = $props();
</script>

<svelte:head>
	<meta name="referrer" content="same-origin" />
</svelte:head>

<GuestPage
	token={data.token}
	guest={data.guest}
	connected={data.connected}
	loadedAtMs={data.nowMs}
/>

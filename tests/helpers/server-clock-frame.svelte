<script lang="ts">
	import { ServerClock } from '#lib/runes/server-clock.svelte.ts';

	/** Shows a page's `ServerClock` as text. */
	let { loadedAtMs }: { loadedAtMs: number } = $props();

	const clock = new ServerClock(() => loadedAtMs, 1000);
</script>

<p>{clock.now}</p>

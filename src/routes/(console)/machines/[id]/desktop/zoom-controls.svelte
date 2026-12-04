<script lang="ts">
	import { IconMinus, IconPlus } from '@tabler/icons-svelte-runes';
	import Button from '#lib/ui/button.svelte';
	import ToolButton from './tool-button.svelte';
	import { MAX_ZOOM, type ZoomControls } from './zoom.ts';

	let { controls }: { controls: ZoomControls } = $props();
	const scale = $derived(controls.scale());
	const factor = 1.25;
</script>

<div class="zoom" role="group" aria-label="Viewer zoom">
	<ToolButton
		label="Zoom out"
		pressed={undefined}
		disabled={scale <= 1}
		onclick={() => {
			controls.step(1 / factor);
		}}
	>
		<IconMinus size={20} />
	</ToolButton>
	<output>{Math.round(scale * 100)}%</output>
	<ToolButton
		label="Zoom in"
		pressed={undefined}
		disabled={scale >= MAX_ZOOM}
		onclick={() => {
			controls.step(factor);
		}}
	>
		<IconPlus size={20} />
	</ToolButton>
	<Button type="button" variant="secondary" size="compact" onclick={controls.reset}
		>Reset zoom to Fit</Button
	>
</div>

<style>
	.zoom {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}

	output {
		min-width: 4ch;
		text-align: center;
		font-variant-numeric: tabular-nums;
	}
</style>

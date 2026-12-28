<script lang="ts">
	import { zoomTransform, type Zoom } from './zoom.ts';

	let {
		picture = $bindable(),
		screenCanvas = $bindable(),
		detailCanvas = $bindable(),
		cursorCanvas = $bindable(),
		pictureWidth = $bindable(),
		pictureHeight = $bindable(),
		filling,
		zoom
	}: {
		picture: HTMLElement | undefined;
		screenCanvas: HTMLCanvasElement | undefined;
		detailCanvas: HTMLCanvasElement | undefined;
		cursorCanvas: HTMLCanvasElement | undefined;
		pictureWidth: number;
		pictureHeight: number;
		filling: boolean;
		zoom: Zoom;
	} = $props();

	const transform = $derived(zoomTransform(zoom));
</script>

<div
	class="picture"
	class:filling
	bind:this={picture}
	bind:clientWidth={pictureWidth}
	bind:clientHeight={pictureHeight}
>
	<canvas class="screen" bind:this={screenCanvas} style:transform aria-hidden="true"></canvas>
	<canvas class="detail" bind:this={detailCanvas} aria-hidden="true"></canvas>
	<canvas class="cursor" bind:this={cursorCanvas} style:transform aria-hidden="true"></canvas>
</div>

<style>
	.picture,
	.screen,
	.detail,
	.cursor {
		position: absolute;
		inset: 0;
		pointer-events: none;
	}

	.picture.filling {
		top: var(--safe-top);
		right: var(--safe-right);
		bottom: var(--safe-bottom);
		left: var(--safe-left);
	}

	.screen,
	.detail,
	.cursor {
		width: 100%;
		height: 100%;
	}

	.screen,
	.cursor {
		transform-origin: 0 0;
		object-fit: contain;
	}
</style>

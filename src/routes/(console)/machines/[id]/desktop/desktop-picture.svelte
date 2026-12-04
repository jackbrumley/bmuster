<script lang="ts">
	import type { DesktopRegion } from '#lib/domain/desktop/messages.ts';
	import type { Size } from './input.ts';
	import { placeCrop } from './viewport-crop.ts';
	import { zoomTransform, type Zoom } from './zoom.ts';

	let {
		picture = $bindable(),
		screenCanvas = $bindable(),
		detailCanvas = $bindable(),
		cursorCanvas = $bindable(),
		pictureWidth = $bindable(),
		pictureHeight = $bindable(),
		filling,
		frameSize,
		display,
		zoom,
		crop
	}: {
		picture: HTMLElement | undefined;
		screenCanvas: HTMLCanvasElement | undefined;
		detailCanvas: HTMLCanvasElement | undefined;
		cursorCanvas: HTMLCanvasElement | undefined;
		pictureWidth: number;
		pictureHeight: number;
		filling: boolean;
		frameSize: Size | undefined;
		display: Size | undefined;
		zoom: Zoom;
		crop: DesktopRegion | undefined;
	} = $props();

	const transform = $derived(zoomTransform(zoom));
	const cropBox = $derived(
		crop !== undefined && frameSize !== undefined && display !== undefined && zoom.scale > 1
			? placeCrop(crop, { width: pictureWidth, height: pictureHeight }, frameSize, display, zoom)
			: undefined
	);
</script>

<div
	class="picture"
	class:filling
	bind:this={picture}
	bind:clientWidth={pictureWidth}
	bind:clientHeight={pictureHeight}
>
	<canvas class="screen" bind:this={screenCanvas} style:transform aria-hidden="true"></canvas>
	<canvas
		class="detail"
		bind:this={detailCanvas}
		hidden={cropBox === undefined}
		style:left={cropBox === undefined ? undefined : `${cropBox.left}px`}
		style:top={cropBox === undefined ? undefined : `${cropBox.top}px`}
		style:width={cropBox === undefined ? undefined : `${cropBox.width}px`}
		style:height={cropBox === undefined ? undefined : `${cropBox.height}px`}
		aria-hidden="true"
	></canvas>
	<canvas class="cursor" bind:this={cursorCanvas} style:transform aria-hidden="true"></canvas>
</div>

<style>
	.picture,
	.screen,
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

	.detail {
		position: absolute;
		pointer-events: none;
	}

	.screen,
	.cursor {
		transform-origin: 0 0;
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
</style>

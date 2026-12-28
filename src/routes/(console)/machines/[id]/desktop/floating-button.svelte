<script lang="ts">
	import { onMount } from 'svelte';
	import { IconClipboard, IconDownload, IconMenu2, IconX } from '@tabler/icons-svelte-runes';
	import { BUTTON_SIZE, clampCorner, snapped, type FloatingPosition } from './floating-position.ts';
	import { PressDrag, type Point } from './press-drag.ts';
	import type { Attention } from './session-actions.ts';

	/**
	 * The round controls button over the screen (SPEC-DESKTOP-FLOATING): a
	 * finger or the mouse drags it anywhere and, let go, it snaps to the
	 * nearest edge. A tap opens the sheet, or on a wide screen expands the
	 * bar. While the sheet is open the button shows an X that closes it, and
	 * sits at `place`, clear of the sheet, without losing its own position
	 * (SPEC-PHONE-SESSIONS part D, 2). A badge shows while something waits
	 * (FB6). It is white in both themes, so it stands out over any remote
	 * screen (FB10). It sits inside `area`, the screen less the safe-area
	 * insets, which its parent draws.
	 */
	let {
		element = $bindable(),
		position = $bindable(),
		area,
		place,
		attention,
		expanded,
		controls,
		shortcut,
		ondragstart,
		onmoved,
		ontap
	}: {
		/** The button itself, for its owner to focus. */
		element: HTMLButtonElement | undefined;
		position: FloatingPosition;
		/** Where the button may sit; its parent's element. */
		area: HTMLElement | undefined;
		/** Where the button shows for now instead of at `position`: its top-left corner in the area. */
		place: Point | undefined;
		attention: Attention | undefined;
		/** What the button opens is open (`aria-expanded`): the button closes it. */
		expanded: boolean;
		/** The id of what it opens, while that is the sheet. */
		controls: string | undefined;
		/** The keyboard shortcut that expands the bar, for the tooltip; undefined where a tap opens the sheet. */
		shortcut: string | undefined;
		ondragstart: () => void;
		/** A drag put the button somewhere new. */
		onmoved: () => void;
		/** A tap; `keyboard` when Enter or Space pressed it. */
		ontap: (keyboard: boolean) => void;
	} = $props();

	/** The button's top-left corner inside the area while it is dragged. */
	let drag = $state<Point>();

	const corner = $derived(drag ?? place);

	const name = $derived(expanded ? 'Close session controls' : 'Session controls');
	const label = $derived(attention === undefined ? name : `${name}, ${attention.text}`);

	function inArea(point: Point): { corner: Point; box: DOMRect } | undefined {
		if (area === undefined) {
			return undefined;
		}
		const box = area.getBoundingClientRect();
		return {
			corner: clampCorner({ x: point.x - box.left, y: point.y - box.top }, box, BUTTON_SIZE),
			box
		};
	}

	const drags = new PressDrag({
		started: () => {
			ondragstart();
		},
		moved: (point) => {
			drag = inArea(point)?.corner;
		},
		dropped: (point) => {
			const at = inArea(point);
			drag = undefined;
			if (at !== undefined) {
				position = snapped(at.corner, at.box, BUTTON_SIZE);
				onmoved();
			}
		}
	});

	onMount(() => () => {
		drags.release();
	});
</script>

<button
	bind:this={element}
	data-raw-button="icon"
	type="button"
	class="fab edge-{position.edge}"
	class:placed={corner !== undefined}
	class:dragging={drag !== undefined}
	style:--at={String(position.at)}
	style:--x={corner === undefined ? undefined : `${corner.x}px`}
	style:--y={corner === undefined ? undefined : `${corner.y}px`}
	aria-label={label}
	title={shortcut === undefined ? label : `${label} (${shortcut})`}
	aria-expanded={expanded}
	aria-controls={controls}
	onpointerdown={(event: PointerEvent) => {
		if (element !== undefined) drags.down(event, element);
	}}
	onmousedown={(event: MouseEvent) => {
		// Taking the focus from the typing area would unfold the sheet and move this button
		// from under the press, so the tap to close would miss.
		if (expanded) event.preventDefault();
	}}
	onclick={(event: MouseEvent) => {
		if (drags.tapped()) ontap(event.detail === 0);
	}}
	>{#if expanded}<IconX size={24} />{:else}<IconMenu2
			size={24}
		/>{/if}{#if attention !== undefined}<span class="badge" aria-hidden="true"
			>{#if attention.kind === 'files'}<IconDownload size={14} />{:else}<IconClipboard
					size={14}
				/>{/if}</span
		>{/if}</button
>

<style>
	.fab {
		--size: 48px;
		/* The button's place along its edge, as a share of the room it can travel. */
		--travel: calc(100% - var(--size));
		--along: calc(var(--travel) * var(--at));
		position: absolute;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: var(--size);
		height: var(--size);
		padding: 0;
		border: 1px solid var(--floating-button-rim);
		border-radius: var(--radius-round);
		background: var(--floating-button-bg);
		box-shadow: var(--shadow-floating-button);
		color: var(--floating-button-fg);
		pointer-events: auto;
		touch-action: none;
		user-select: none;
		cursor: grab;
	}

	/* White in both themes (FB10), so the theme's focus ring could vanish over a light screen. */
	.fab:focus-visible {
		outline: 2px solid transparent;
		box-shadow: var(--shadow-floating-button-focus);
	}

	.fab.edge-left {
		top: var(--along);
		left: 0;
	}

	.fab.edge-right {
		top: var(--along);
		right: 0;
	}

	.fab.edge-top {
		top: 0;
		left: var(--along);
	}

	.fab.edge-bottom {
		bottom: 0;
		left: var(--along);
	}

	.fab.placed {
		top: var(--y);
		right: auto;
		bottom: auto;
		left: var(--x);
	}

	.fab.dragging {
		cursor: grabbing;
	}

	/* Something waits: files to download, or a clipboard notice. */
	.badge {
		position: absolute;
		top: -4px;
		right: -4px;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 20px;
		height: 20px;
		border: 2px solid var(--floating-button-bg);
		border-radius: var(--radius-round);
		background: var(--brand);
		color: var(--brand-contrast);
	}
</style>

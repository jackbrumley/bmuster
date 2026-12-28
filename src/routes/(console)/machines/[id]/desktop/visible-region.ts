import type { DesktopRegion } from '#lib/domain/desktop/messages.ts';
import { contentBox, type Box, type Size } from './input.ts';
import { visibleArea, zoomedBox, type Zoom } from './zoom.ts';

/** The part of the display on view, in the display's coordinates; undefined when not zoomed in. */
export function visibleRegion(
	box: Box,
	picture: Size,
	display: Size,
	zoom: Zoom
): DesktopRegion | undefined {
	if (zoom.scale <= 1 || box.width <= 0 || box.height <= 0) return undefined;
	const content = contentBox(zoomedBox(box, zoom), picture);
	const visible = visibleArea(box, zoom, picture);
	const x = Math.max(
		0,
		Math.floor(((visible.left - content.left) * display.width) / content.width)
	);
	const y = Math.max(
		0,
		Math.floor(((visible.top - content.top) * display.height) / content.height)
	);
	const right = Math.min(
		display.width,
		Math.ceil(((visible.left + visible.width - content.left) * display.width) / content.width)
	);
	const bottom = Math.min(
		display.height,
		Math.ceil(((visible.top + visible.height - content.top) * display.height) / content.height)
	);
	return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : undefined;
}

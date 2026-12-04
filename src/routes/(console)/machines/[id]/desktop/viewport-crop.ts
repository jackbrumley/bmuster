import type { DesktopRegion } from '#lib/domain/desktop/messages.ts';
import { contentBox, type Box, type Size } from './input.ts';
import { localContent, visibleArea, zoomedBox, type Zoom } from './zoom.ts';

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

export function containsRegion(region: DesktopRegion, visible: DesktopRegion): boolean {
	return (
		region.x <= visible.x &&
		region.y <= visible.y &&
		region.x + region.width >= visible.x + visible.width &&
		region.y + region.height >= visible.y + visible.height
	);
}

export function padRegion(visible: DesktopRegion, display: Size): DesktopRegion {
	const marginX = Math.ceil(visible.width * 0.15);
	const marginY = Math.ceil(visible.height * 0.15);
	const x = Math.max(0, visible.x - marginX);
	const y = Math.max(0, visible.y - marginY);
	return {
		x,
		y,
		width: Math.min(display.width, visible.x + visible.width + marginX) - x,
		height: Math.min(display.height, visible.y + visible.height + marginY) - y
	};
}

export function placeCrop(
	region: DesktopRegion,
	box: Size,
	picture: Size,
	display: Size,
	zoom: Zoom
): Box {
	const content = localContent(box, picture);
	return {
		left: zoom.x + (content.left + (content.width * region.x) / display.width) * zoom.scale,
		top: zoom.y + (content.top + (content.height * region.y) / display.height) * zoom.scale,
		width: (content.width * region.width * zoom.scale) / display.width,
		height: (content.height * region.height * zoom.scale) / display.height
	};
}

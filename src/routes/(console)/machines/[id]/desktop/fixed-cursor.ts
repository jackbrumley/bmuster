import { toDisplay, type Box, type Geometry, type Point } from './input.ts';
import { localContent, MAX_ZOOM, zoomedBox, type Zoom } from './zoom.ts';

/**
 * The fixed cursor touch mode (SPEC-DESKTOP-FLOATING FA22–FA24): the remote
 * pointer stays at the centre of the stage and a finger moves the picture
 * under it, like a map. The centre is the geometry's: the middle of the part
 * of the picture box that an open sheet leaves showing (SPEC-PHONE-SESSIONS
 * part D, 5), so it need not be the middle of the box. Unlike the other modes
 * the picture may move past its edges (the stage's background shows beyond
 * it), as far as it takes to bring any point of the picture, corners
 * included, under the centre. Same `Zoom` as zoom.ts: the picture box drawn
 * `translate(x, y) scale(s)`.
 */

/** The middle of a box on the page. */
export function centreOf(box: Box): Point {
	return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

/**
 * Keeps the scale within 1x–5x and the centre over the picture: the picture
 * may move until its edge (letterbox bars aside) reaches the centre, so for
 * a picture that fills the box, half the box each way.
 */
export function clampFixed(zoom: Zoom, view: Geometry): Zoom {
	const scale = Math.min(Math.max(zoom.scale, 1), MAX_ZOOM);
	const content = localContent(view.box, view.picture);
	const clamp = (offset: number, centre: number, start: number, size: number) =>
		Math.min(Math.max(offset, centre - (start + size) * scale), centre - start * scale);
	return {
		scale,
		x: clamp(zoom.x, view.centre.x - view.box.left, content.left, content.width),
		y: clamp(zoom.y, view.centre.y - view.box.top, content.top, content.height)
	};
}

/** The display pixel under the centre: where the remote pointer is. */
export function underCentre(zoom: Zoom, view: Geometry): Point {
	return toDisplay(view.centre, zoomedBox(view.box, zoom), view.picture, view.display);
}

/** The view at `scale` with the display pixel `point` under the centre. */
export function centredOn(scale: number, point: Point, view: Geometry): Zoom {
	const content = localContent(view.box, view.picture);
	const at = Math.min(Math.max(scale, 1), MAX_ZOOM);
	const x = content.left + (point.x / view.display.width) * content.width;
	const y = content.top + (point.y / view.display.height) * content.height;
	return clampFixed(
		{
			scale: at,
			x: view.centre.x - view.box.left - x * at,
			y: view.centre.y - view.box.top - y * at
		},
		view
	);
}

/** A finger moved the picture by `dx`, `dy` page pixels. */
export function dragged(zoom: Zoom, dx: number, dy: number, view: Geometry): Zoom {
	return clampFixed({ scale: zoom.scale, x: zoom.x + dx, y: zoom.y + dy }, view);
}

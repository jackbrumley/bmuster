import type { DetailTile, FrameHeader } from '#lib/domain/desktop/frame.ts';
import type { Box, Size } from './input.ts';
import { localContent, type Zoom } from './zoom.ts';

/**
 * The sharp tiles kept while zoomed in (SPEC-SHARP-PICTURE): a grid of 128×128 tiles over the
 * whole display. The agent knows which ones are here and says which to forget. When the zoom calls
 * for another grid, the old one's tiles stay underneath, stretched, until the new ones cover the view.
 */

const TILE = 128;
/** The agent keeps within this too; more means the two sides no longer agree. */
export const MAX_DETAIL_TILES = 1024;

/** What a kept tile is drawn with; closed when it goes. */
export type Drawable = { close: () => void };

type Kept<T> = { rect: Box; image: T };
type Grid<T> = { number: number; size: Size; tiles: Map<string, Kept<T>> };

/** One tile to draw, in the stage's pixels. */
export type Placed<T> = { box: Box; image: T };

function keyOf(tile: { x: number; y: number }): string {
	return `${tile.x},${tile.y}`;
}

function overlaps(a: Box, b: Size): boolean {
	return a.left < b.width && a.top < b.height && a.left + a.width > 0 && a.top + a.height > 0;
}

export class DetailTiles<T extends Drawable> {
	#grid: Grid<T> | undefined;
	#before: Grid<T> | undefined;

	/** A new grid: nothing of it is here yet. */
	start(number: number, size: Size): void {
		if (this.#grid !== undefined && this.#grid.tiles.size > 0) {
			this.#drop(this.#before);
			this.#before = this.#grid;
		}
		this.#grid = { number, size, tiles: new Map() };
	}

	clear(): void {
		this.#drop(this.#grid);
		this.#drop(this.#before);
		this.#grid = undefined;
		this.#before = undefined;
	}

	/**
	 * Whether a part belongs to the grid in use: `late` for one of a grid that is gone, `bad` when
	 * its tiles are not on the grid it names, or are more than the agent may send.
	 */
	check(
		grid: number,
		header: Pick<FrameHeader, 'width' | 'height'>,
		tiles: readonly DetailTile[]
	): 'fits' | 'late' | 'bad' {
		const current = this.#grid;
		if (current?.number !== grid) return 'late';
		const { width, height } = current.size;
		const onGrid = tiles.every(
			({ x, y, w, h }) =>
				x < width &&
				y < height &&
				x % TILE === 0 &&
				y % TILE === 0 &&
				w === Math.min(TILE, width - x) &&
				h === Math.min(TILE, height - y)
		);
		if (!onGrid || header.width !== width || header.height !== height) return 'bad';
		const keys = new Set(current.tiles.keys());
		for (const tile of tiles) {
			if (tile.format === 'forget') keys.delete(keyOf(tile));
			else keys.add(keyOf(tile));
		}
		return keys.size > MAX_DETAIL_TILES ? 'bad' : 'fits';
	}

	/** Keeps a decoded tile, or forgets one (`undefined`). A tile of a grid that is gone is closed. */
	put(grid: number, tile: DetailTile, image: T | undefined): void {
		const current = this.#grid;
		if (current?.number !== grid) {
			image?.close();
			return;
		}
		const key = keyOf(tile);
		current.tiles.get(key)?.image.close();
		if (image === undefined) {
			current.tiles.delete(key);
		} else {
			current.tiles.set(key, {
				rect: { left: tile.x, top: tile.y, width: tile.w, height: tile.h },
				image
			});
		}
	}

	/**
	 * What to draw on a stage of `stage` pixels under `zoom`, in order: the old grid's tiles, then the
	 * current one's. `picture` is the whole picture's size, for where it sits in the stage. Edges are
	 * rounded to `density` pixels to a stage pixel, so neighbours meet without a seam.
	 */
	placed(stage: Size, picture: Size, zoom: Zoom, density: number): Placed<T>[] {
		if (zoom.scale <= 1) return [];
		const content = localContent(stage, picture);
		const round = (at: number) => Math.round(at * density) / density;
		const place = (grid: Grid<T>, rect: Box): Box => {
			const x = (at: number) =>
				round(zoom.x + (content.left + (content.width * at) / grid.size.width) * zoom.scale);
			const y = (at: number) =>
				round(zoom.y + (content.top + (content.height * at) / grid.size.height) * zoom.scale);
			const left = x(rect.left);
			const top = y(rect.top);
			return {
				left,
				top,
				width: x(rect.left + rect.width) - left,
				height: y(rect.top + rect.height) - top
			};
		};
		if (this.#grid !== undefined && this.#covers(this.#grid, stage, place)) {
			this.#drop(this.#before);
			this.#before = undefined;
		}
		return [this.#before, this.#grid].flatMap((grid) =>
			grid === undefined
				? []
				: [...grid.tiles.values()]
						.map(({ rect, image }) => ({ box: place(grid, rect), image }))
						.filter(({ box }) => overlaps(box, stage))
		);
	}

	/** Every tile of `grid` on view is here. */
	#covers(grid: Grid<T>, stage: Size, place: (grid: Grid<T>, rect: Box) => Box): boolean {
		for (let top = 0; top < grid.size.height; top += TILE) {
			for (let left = 0; left < grid.size.width; left += TILE) {
				const rect = {
					left,
					top,
					width: Math.min(TILE, grid.size.width - left),
					height: Math.min(TILE, grid.size.height - top)
				};
				if (!grid.tiles.has(`${left},${top}`) && overlaps(place(grid, rect), stage)) return false;
			}
		}
		return true;
	}

	#drop(grid: Grid<T> | undefined): void {
		for (const { image } of grid?.tiles.values() ?? []) image.close();
	}
}

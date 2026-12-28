import { describe, expect, it } from 'vitest';
import type { DetailTile } from '#lib/domain/desktop/frame.ts';
import { DetailTiles, MAX_DETAIL_TILES } from './detail-tiles.ts';

// SPEC-SHARP-PICTURE S5, S7, S8: the tiles the browser keeps.

class Image {
	closed = false;
	readonly name: string;
	constructor(name: string) {
		this.name = name;
	}
	close(): void {
		this.closed = true;
	}
}

function tile(column: number, row: number, format: DetailTile['format'] = 'jpeg'): DetailTile {
	return { x: column * 128, y: row * 128, w: 128, h: 128, format, bytes: new Uint8Array() };
}

const STAGE = { width: 256, height: 256 };
const GRID = { width: 512, height: 512 };
/** Twice the size, from the top-left corner: the grid's first four tiles fill the stage. */
const ZOOM = { scale: 2, x: 0, y: 0 };

function names(tiles: DetailTiles<Image>): string[] {
	return tiles.placed(STAGE, STAGE, ZOOM, 1).map(({ image }) => image.name);
}

describe('the sharp tiles kept', () => {
	it('S6: puts each tile in its place, and leaves out those off the stage', () => {
		const tiles = new DetailTiles<Image>();
		tiles.start(1, GRID);
		const on = new Image('on');
		tiles.put(1, tile(1, 0), on);
		tiles.put(1, tile(3, 3), new Image('off'));
		expect(tiles.placed(STAGE, STAGE, ZOOM, 1)).toEqual([
			{ box: { left: 128, top: 0, width: 128, height: 128 }, image: on }
		]);
		expect(tiles.placed(STAGE, STAGE, { scale: 1, x: 0, y: 0 }, 1)).toEqual([]);
	});

	it('S6: neighbours meet without a gap at any zoom', () => {
		const tiles = new DetailTiles<Image>();
		tiles.start(1, GRID);
		tiles.put(1, tile(0, 0), new Image('left'));
		tiles.put(1, tile(1, 0), new Image('right'));
		const [left, right] = tiles.placed(STAGE, STAGE, { scale: 1.37, x: -0.4, y: 0 }, 2.625);
		expect((left?.box.left ?? 0) + (left?.box.width ?? 0)).toBeCloseTo(right?.box.left ?? 0, 9);
	});

	it('S5: forgets a tile that is out of date, and closes what it replaces', () => {
		const tiles = new DetailTiles<Image>();
		tiles.start(1, GRID);
		const first = new Image('first');
		const second = new Image('second');
		tiles.put(1, tile(0, 0), first);
		tiles.put(1, tile(0, 0), second);
		expect(first.closed).toBe(true);
		expect(names(tiles)).toEqual(['second']);
		tiles.put(1, tile(0, 0, 'forget'), undefined);
		expect(second.closed).toBe(true);
		expect(names(tiles)).toEqual([]);
	});

	it('S7: a new grid keeps the old tiles underneath until its own cover the view', () => {
		const tiles = new DetailTiles<Image>();
		tiles.start(1, GRID);
		const old = new Image('old');
		tiles.put(1, tile(0, 0), old);
		tiles.start(2, { width: 1024, height: 1024 });
		expect(names(tiles)).toEqual(['old']);
		for (let row = 0; row < 4; row += 1) {
			for (let column = 0; column < 4; column += 1) {
				expect(old.closed).toBe(false);
				tiles.put(2, tile(column, row), new Image('new'));
				names(tiles);
			}
		}
		expect(old.closed).toBe(true);
		expect(new Set(names(tiles))).toEqual(new Set(['new']));
	});

	it('S9: a tile of a grid that is gone is closed, not kept', () => {
		const tiles = new DetailTiles<Image>();
		tiles.start(1, GRID);
		tiles.start(2, GRID);
		const late = new Image('late');
		tiles.put(1, tile(0, 0), late);
		expect(late.closed).toBe(true);
		expect(tiles.check(1, GRID, [tile(0, 0)])).toBe('late');
	});

	it('S8, S10: refuses tiles off the grid and more than the limit', () => {
		const tiles = new DetailTiles<Image>();
		tiles.start(1, GRID);
		expect(tiles.check(1, GRID, [tile(0, 0)])).toBe('fits');
		expect(tiles.check(1, GRID, [tile(4, 0)])).toBe('bad');
		expect(tiles.check(1, GRID, [{ ...tile(0, 0), x: 5 }])).toBe('bad');
		expect(tiles.check(1, GRID, [{ ...tile(0, 0), w: 64 }])).toBe('bad');
		expect(tiles.check(1, { width: 512, height: 640 }, [tile(0, 0)])).toBe('bad');

		const wide = { width: 128 * 1200, height: 128 };
		tiles.start(2, wide);
		const many = Array.from({ length: MAX_DETAIL_TILES }, (_, column) => tile(column, 0));
		expect(tiles.check(2, wide, many)).toBe('fits');
		expect(tiles.check(2, wide, [...many, tile(1100, 0)])).toBe('bad');
		// The agent forgets first, then sends.
		for (const one of many) tiles.put(2, one, new Image('kept'));
		expect(tiles.check(2, wide, [tile(0, 0, 'forget'), tile(1100, 0)])).toBe('fits');
	});
});

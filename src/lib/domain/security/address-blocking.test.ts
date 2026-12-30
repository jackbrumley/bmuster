import { describe, expect, it } from 'vitest';
import { BLOCK_AT_POINTS, blockMs, pointsFor } from './address-blocking.ts';

describe('address blocking (SPEC-SECURITY-TAB 3)', () => {
	it('ST5: blocks last longer each time, up to 7 days', () => {
		const minutes = [0, 1, 2, 3, 4, 5, 60].map((earlier) => blockMs(earlier) / 60_000);
		expect(minutes).toEqual([1, 5, 30, 240, 1440, 10_080, 10_080]);
	});

	it('ST5: three scanner paths or one paused address make a block; two wrong pages do not', () => {
		expect(pointsFor('probe') * 2).toBeLessThan(BLOCK_AT_POINTS);
		expect(pointsFor('probe') * 3).toBeGreaterThanOrEqual(BLOCK_AT_POINTS);
		expect(pointsFor('address-paused')).toBe(BLOCK_AT_POINTS);
		expect(pointsFor('unknown-address') * 2).toBeLessThan(BLOCK_AT_POINTS);
		expect(pointsFor('blocked')).toBe(0);
	});
});

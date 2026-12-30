import { describe, expect, it } from 'vitest';
import { requestLimiter } from './request-limits.ts';

const NOW = Date.UTC(2027, 0, 5);

describe('how often one address may ask (SPEC-ADMIN-SAFETY part 14)', () => {
	it('AS23: refuses past the limit until the window has passed, one address at a time', () => {
		const limiter = requestLimiter({ max: 2, windowMs: 1000 });
		expect(limiter.take('192.0.2.1', NOW)).toBe(true);
		expect(limiter.spent('192.0.2.1', NOW)).toBe(false);
		expect(limiter.take('192.0.2.1', NOW + 1)).toBe(true);
		expect(limiter.spent('192.0.2.1', NOW + 1)).toBe(true);
		expect(limiter.take('192.0.2.1', NOW + 999)).toBe(false);
		expect(limiter.take('192.0.2.2', NOW + 999)).toBe(true);
		expect(limiter.take('192.0.2.1', NOW + 1000)).toBe(true);
	});

	it('AS23: every address of one IPv6 connection is one address', () => {
		const limiter = requestLimiter({ max: 1, windowMs: 1000 });
		expect(limiter.take('2001:db8:1:2::1', NOW)).toBe(true);
		expect(limiter.take('2001:db8:1:2:ffff::9', NOW)).toBe(false);
		expect(limiter.take('2001:db8:1:3::1', NOW)).toBe(true);
	});

	it('AS23: a flood of addresses does not grow the memory for ever', () => {
		const limiter = requestLimiter({ max: 1, windowMs: 60_000 });
		for (let at = 0; at <= 20_000; at += 1) {
			limiter.take(`10.${String(at >> 16)}.${String((at >> 8) & 255)}.${String(at & 255)}`, NOW);
		}
		// The first was forgotten; the latest is still counted.
		expect(limiter.spent('10.0.0.0', NOW)).toBe(false);
		expect(limiter.spent('10.0.78.32', NOW)).toBe(true);
	});
});

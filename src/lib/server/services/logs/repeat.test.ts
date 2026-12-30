import { afterEach, describe, expect, it, vi } from 'vitest';
import { repeat } from './repeat.ts';

afterEach(() => {
	vi.useRealTimers();
});

describe('jobs the server repeats (SPEC-ADMIN-SAFETY part 14)', () => {
	it('AS21: one that throws is tried again and does not end the server', () => {
		vi.useFakeTimers();
		const job = vi
			.fn<() => void>()
			.mockImplementationOnce(() => {
				throw new Error('database is locked');
			})
			.mockReturnValue(undefined);
		repeat('Testing', 1000, job);
		expect(() => vi.advanceTimersByTime(2000)).not.toThrow();
		expect(job).toHaveBeenCalledTimes(2);
	});
});

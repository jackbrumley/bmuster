import { z } from 'zod';

/** The furthest a JavaScript date reaches either side of 1970; beyond it a date is not a date. */
const FURTHEST_MS = 8.64e15;

/**
 * A time from another machine, in Unix milliseconds. Bounded, because a number that is no date
 * cannot be stored or shown (SPEC-ADMIN-SAFETY part 14).
 */
export const timestampMsSchema = z.int().min(0).max(FURTHEST_MS);

/**
 * When a file or folder says it was changed. Any program can write nonsense there, so a time that is
 * no date reads as unknown rather than hiding the whole folder.
 */
export const fileTimeMsSchema = z
	.int()
	.nullable()
	.transform((ms) => (ms !== null && Math.abs(ms) <= FURTHEST_MS ? ms : null));

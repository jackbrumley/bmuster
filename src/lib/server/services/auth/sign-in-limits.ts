import { and, count, eq, gt, inArray, lt, max, min } from 'drizzle-orm';
import { signInFailures } from '../../database/schema.ts';
import type { Queryable } from '../../database/connection.ts';

/**
 * Password guessing limits (SPEC-SIGN-IN S4, 7):
 * - 5 failures for one email within 15 minutes pause that email for 5 minutes
 *   after the latest failure, whichever address they came from;
 * - 20 failures from one address within 10 minutes pause that address until
 *   the oldest of them is 10 minutes old.
 * A paused attempt is refused before the password is checked.
 *
 * An attempt is counted before it is checked, and forgotten if it was right
 * (SPEC-SECURITY-HARDENING A2): counted afterwards, attempts sent together would
 * all pass the pause check before any of them failed. Signing in and proving who
 * you are once signed in count apart (A3), so neither can pause the other.
 */
/** What a paused sign-in, code or password check is told. */
export const PAUSED = 'Too many attempts. Wait a few minutes, then try again.';

export const EMAIL_LIMIT = { failures: 5, windowMs: 15 * 60_000, pauseMs: 5 * 60_000 } as const;
export const ADDRESS_LIMIT = { failures: 20, windowMs: 10 * 60_000 } as const;

/** Failures older than this are deleted. */
const KEEP_MS = 24 * 60 * 60_000;

type Counter = (typeof signInFailures.$inferSelect)['counter'];

export type Attempt = { email: string; address: string; counter: Counter };

export type Pause = { kind: 'none' } | { kind: 'paused'; untilMs: number; by: 'email' | 'address' };

export function signInPause(database: Queryable, attempt: Attempt, now: number): Pause {
	const byEmail = database
		.select({ total: count(), latest: max(signInFailures.failedAt) })
		.from(signInFailures)
		.where(
			and(
				eq(signInFailures.email, attempt.email),
				eq(signInFailures.counter, attempt.counter),
				gt(signInFailures.failedAt, new Date(now - EMAIL_LIMIT.windowMs))
			)
		)
		.get();
	if (byEmail !== undefined && byEmail.total >= EMAIL_LIMIT.failures && byEmail.latest !== null) {
		const untilMs = byEmail.latest.getTime() + EMAIL_LIMIT.pauseMs;
		if (untilMs > now) {
			return { kind: 'paused', untilMs, by: 'email' };
		}
	}
	const byAddress = database
		.select({ total: count(), oldest: min(signInFailures.failedAt) })
		.from(signInFailures)
		.where(
			and(
				eq(signInFailures.address, attempt.address),
				eq(signInFailures.counter, attempt.counter),
				gt(signInFailures.failedAt, new Date(now - ADDRESS_LIMIT.windowMs))
			)
		)
		.get();
	if (
		byAddress !== undefined &&
		byAddress.total >= ADDRESS_LIMIT.failures &&
		byAddress.oldest !== null
	) {
		return {
			kind: 'paused',
			untilMs: byAddress.oldest.getTime() + ADDRESS_LIMIT.windowMs,
			by: 'address'
		};
	}
	return { kind: 'none' };
}

export type CountedAttempt = { kind: 'counted'; id: string } | Extract<Pause, { kind: 'paused' }>;

/**
 * Counts an attempt as failed before it is checked, unless it is paused. Nothing else runs
 * between the look and the count: both are synchronous. A right answer calls `forgetAttempt`,
 * or `clearSignInFailures` once it is enough on its own.
 */
export function countAttempt(database: Queryable, attempt: Attempt, now: number): CountedAttempt {
	const pause = signInPause(database, attempt, now);
	if (pause.kind === 'paused') {
		return pause;
	}
	database
		.delete(signInFailures)
		.where(lt(signInFailures.failedAt, new Date(now - KEEP_MS)))
		.run();
	const id = crypto.randomUUID();
	database
		.insert(signInFailures)
		.values({ id, ...attempt, failedAt: new Date(now) })
		.run();
	return { kind: 'counted', id };
}

/** This attempt was right, but earlier wrong ones still count (a second step is to come). */
export function forgetAttempt(database: Queryable, id: string): void {
	database.delete(signInFailures).where(eq(signInFailures.id, id)).run();
}

/** Clears an email's failures: a finished sign-in, a right re-check, or a reset (both counters). */
export function clearSignInFailures(
	database: Queryable,
	email: string,
	counters: readonly Counter[]
): void {
	database
		.delete(signInFailures)
		.where(and(eq(signInFailures.email, email), inArray(signInFailures.counter, [...counters])))
		.run();
}

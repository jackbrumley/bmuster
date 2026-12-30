import { requestLimiter } from '../limits/request-limits.ts';

/**
 * Dynamic Client Registration is open to anyone, so it is rate-limited per address (SPEC-MCP M6):
 * at most 10 registrations an hour. Registering grants nothing.
 */
const limiter = requestLimiter({ max: 10, windowMs: 60 * 60_000 });

/** Counts this registration and says whether it may go ahead. */
export function registrationAllowed(address: string, now: number): boolean {
	return limiter.take(address, now);
}

import { limitKey } from '#lib/domain/settings/client-address.ts';

/**
 * How often one address may ask (SPEC-ADMIN-SAFETY part 14): a count per address that starts again
 * once its window has passed. Kept in memory: a restart forgets it, which costs no more than one
 * more window's allowance. An IPv6 address counts by its /64 (`limitKey`).
 */
export type RequestLimiter = {
	/** Counts one request and says whether it may go ahead. */
	take: (address: string, now: number) => boolean;
	/** Whether the allowance is used up, without counting: for limits that count only failures. */
	spent: (address: string, now: number) => boolean;
};

/** Beyond this many addresses the one counted longest ago is forgotten, so memory stays bounded. */
const MAX_ADDRESSES = 20_000;

type Count = { startedAt: number; taken: number };

export function requestLimiter(limit: { max: number; windowMs: number }): RequestLimiter {
	const counts = new Map<string, Count>();
	const current = (key: string, now: number): Count | undefined => {
		const count = counts.get(key);
		return count === undefined || now - count.startedAt >= limit.windowMs ? undefined : count;
	};
	return {
		take(address, now) {
			const key = limitKey(address);
			const count = current(key, now);
			if (count !== undefined) {
				if (count.taken >= limit.max) {
					return false;
				}
				count.taken += 1;
				return true;
			}
			// Deleted first, so the order of the map is the order the windows started in.
			counts.delete(key);
			if (counts.size >= MAX_ADDRESSES) {
				const [oldest] = counts.keys();
				if (oldest !== undefined) counts.delete(oldest);
			}
			counts.set(key, { startedAt: now, taken: 1 });
			return true;
		},
		spent(address, now) {
			const count = current(limitKey(address), now);
			return count !== undefined && count.taken >= limit.max;
		}
	};
}

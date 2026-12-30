import { createHash } from 'node:crypto';
import { discoverProvider, type Discover } from './oidc-sign-in.ts';

/**
 * A provider's endpoints and keys, kept for five minutes between sign-ins (SPEC-ADMIN-SAFETY part
 * 14): starting a sign-in is open to anyone, and must not make this server ask the provider each
 * time. Saving a provider in Settings always asks afresh. A failure is never kept.
 */
const KEEP_MS = 5 * 60_000;
const MOST_KEPT = 50;

type Kept = { at: number; found: ReturnType<Discover> };

export function keptDiscovery(discover: Discover, clock: () => number): Discover {
	const kept = new Map<string, Kept>();
	return (provider) => {
		const key = createHash('sha256')
			.update(JSON.stringify([provider.issuer, provider.clientId, provider.clientSecret]))
			.digest('hex');
		const known = kept.get(key);
		if (known !== undefined && clock() - known.at < KEEP_MS) {
			return known.found;
		}
		if (kept.size >= MOST_KEPT) {
			kept.clear();
		}
		const found = discover(provider);
		kept.set(key, { at: clock(), found });
		found.catch(() => {
			kept.delete(key);
		});
		return found;
	};
}

/** What signing in and linking use. */
export const discoverForSignIn = keptDiscovery(discoverProvider, Date.now);

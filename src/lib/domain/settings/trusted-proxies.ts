import type { ClientTrace } from './client-address.ts';

/** The Trusted proxies setting (SPEC-PROXY), as the audit log, alerts and Settings name it. */
export const TRUSTED_PROXIES_LABEL = 'Trusted proxies';

/** Where the panel is on Settings → Security: the notice and Status link to it. */
export const TRUSTED_PROXIES_ANCHOR = 'trusted-proxies';

/** `add` takes an address or range as typed; `remove` one as the list has it. */
export type ProxyChange = { kind: 'add' | 'remove'; proxy: string };

/** A proxy nobody has said is trusted: its address, and the one trusting it would record. */
export type UnknownProxy = { proxy: string; client: string };

/** What the Trusted proxies panel shows: the list, and how this admin's own request arrived. */
export type TrustedProxiesView = { trusted: string[]; you: ClientTrace };

/**
 * The proxy to tell an admin about (SPEC-PROXY rule 4): the one their request came from itself.
 * Further along a chain that is already trusted, only the panel asks.
 */
export function unknownProxy({ address, claim }: ClientTrace): UnknownProxy | null {
	return claim.kind === 'claimed' && claim.by === 'connection'
		? { proxy: address, client: claim.address }
		: null;
}

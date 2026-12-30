import type { RefusalKind } from '#lib/domain/security/address-blocking.ts';

/**
 * Where everything that turns a request away reports it (SPEC-SECURITY-TAB 2): **security work**.
 * The first look at a request, the hooks and the sign-in limits only say what they refused; the
 * address guard, registered at start-up, counts it and decides about blocks. Kept on globalThis
 * because server.ts and the built app each load their own copy of this module.
 */
export type Refusal = {
	/** The visitor's address as SPEC-PROXY works it out. */
	address: string;
	kind: RefusalKind;
	/** The path tried, or the route when it is known; empty when there is none to show. */
	path: string;
	/** Counted, but never held against the address: see `Visit` in address-guard.ts. */
	harmless: boolean;
};

/** A request as the first look sees it, before the app has worked anything out. */
export type RawVisit = {
	connection: string | undefined;
	forwardedFor: string | null;
	path: string;
	hasSessionCookie: boolean;
	crossSite: boolean;
};

export type AddressWatch = {
	refused: (refusal: Refusal) => void;
	/** Whether the first look turns this request away because of its address. */
	turnsAway: (visit: RawVisit) => boolean;
	/** The same for what the first look itself refuses. */
	rawRefused: (visit: RawVisit, kind: RefusalKind) => void;
	/**
	 * Someone signed in came through a proxy nobody has trusted yet. Its address is everybody's, so
	 * it is never blocked by points, whoever attacks through it.
	 */
	signedInThrough: (address: string) => void;
};

/**
 * Whether another website made a browser send this. Browsers say so only over HTTPS; over plain
 * HTTP the page it came from tells. A header that is missing proves nothing, so then it is not.
 */
export function isFromAnotherSite(request: {
	host: string | null;
	fetchSite: string | null;
	/** Origin, or else Referer. */
	from: string | null;
}): boolean {
	const { host, fetchSite, from } = request;
	if (fetchSite !== null) {
		return fetchSite === 'cross-site';
	}
	return from !== null && (!URL.canParse(from) || new URL(from).host !== host);
}

const KEY = Symbol.for('bmuster.address-watch');

function isAddressWatch(value: unknown): value is AddressWatch {
	return (
		typeof value === 'object' &&
		value !== null &&
		'refused' in value &&
		typeof value.refused === 'function' &&
		'turnsAway' in value &&
		typeof value.turnsAway === 'function' &&
		'rawRefused' in value &&
		typeof value.rawRefused === 'function' &&
		'signedInThrough' in value &&
		typeof value.signedInThrough === 'function'
	);
}

export function registerAddressWatch(watch: AddressWatch): void {
	Reflect.set(globalThis, KEY, watch);
}

/** Undefined before start-up has finished, and in tests that do not need it. */
export function addressWatch(): AddressWatch | undefined {
	const watch: unknown = Reflect.get(globalThis, KEY);
	return isAddressWatch(watch) ? watch : undefined;
}

/** Reports one refusal. The guard never throws, so a refusal stays a refusal whatever happens. */
export function noteRefusal(refusal: Refusal): void {
	addressWatch()?.refused(refusal);
}

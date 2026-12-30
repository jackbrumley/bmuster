/**
 * Whose address a request comes from when proxies stand in front (SPEC-PROXY): **security work**,
 * since the answer decides the sign-in limits and is what the audit log records. Pure and
 * browser-safe, so Settings checks an address with the code the server uses; its own parser,
 * because `node:net` is not in the browser.
 *
 * An IPv4 address written as IPv6 (`::ffff:192.0.2.1`) counts as IPv4 everywhere, and addresses
 * are written one way (RFC 5952), so one client is one address to the limits.
 */
type Address = { family: 4 | 6; bits: bigint };

/** `bits` has nothing set beyond `prefix`; a single address has the full prefix. */
export type AddressRange = Address & { prefix: number };

const WIDTH = { 4: 32, 6: 128 } as const;

/** The widest range that can be trusted, so a slip cannot trust half the internet. */
const WIDEST = { 4: 16, 6: 48 } as const;

/** Longer than any address, zone included: the rest is not worth reading. */
const LONGEST = 100;

const BYTE = /^(?:0|[1-9]\d{0,2})$/;
const GROUP = /^[0-9a-f]{1,4}$/i;

/** The value of `parts` read as digits of `bitsEach` bits, most significant first. */
function joined(parts: readonly number[], bitsEach: bigint): bigint {
	return parts.reduce((bits, part) => (bits << bitsEach) | BigInt(part), 0n);
}

function parseIpv4(text: string): bigint | undefined {
	const parts = text.split('.');
	if (parts.length !== 4 || !parts.every((part) => BYTE.test(part) && Number(part) < 256)) {
		return undefined;
	}
	return joined(parts.map(Number), 8n);
}

/** Groups on one side of `::`; none for an empty side. */
function parseGroups(text: string): number[] | undefined {
	if (text === '') {
		return [];
	}
	const parts = text.split(':');
	return parts.every((part) => GROUP.test(part))
		? parts.map((part) => Number.parseInt(part, 16))
		: undefined;
}

function parseIpv6(text: string): bigint | undefined {
	// The last 32 bits may be written as IPv4; the rest is then read as if they were two groups.
	const dotted = /^(.*:)([\d.]+\.[\d.]+)$/.exec(text);
	if (dotted !== null) {
		const low = parseIpv4(dotted[2] ?? '');
		return low === undefined
			? undefined
			: parseIpv6(`${dotted[1] ?? ''}${(low >> 16n).toString(16)}:${(low & 0xffffn).toString(16)}`);
	}
	const sides = text.split('::').map(parseGroups);
	const [head, tail] = sides;
	if (head === undefined || sides.length > 2) {
		return undefined;
	}
	if (sides.length === 1) {
		return head.length === 8 ? joined(head, 16n) : undefined;
	}
	if (tail === undefined || head.length + tail.length > 7) {
		return undefined;
	}
	const zeros = Array.from({ length: 8 - head.length - tail.length }, () => 0);
	return joined([...head, ...zeros, ...tail], 16n);
}

/** Whether the bits are an IPv4 address written as IPv6. */
const isMapped = (bits: bigint): boolean => bits >> 32n === 0xffffn;

function ipv6Address(bits: bigint): Address {
	return isMapped(bits) ? { family: 4, bits: bits & 0xffff_ffffn } : { family: 6, bits };
}

/** A bare address. A link-local one may name its network card (`%eth0`), which is dropped. */
function parseAddress(text: string): Address | undefined {
	if (text.length > LONGEST) {
		return undefined;
	}
	if (!text.includes(':')) {
		const bits = parseIpv4(text);
		return bits === undefined ? undefined : { family: 4, bits };
	}
	const bits = parseIpv6(text.replace(/%[^%]+$/, ''));
	return bits === undefined ? undefined : ipv6Address(bits);
}

/** One entry of X-Forwarded-For: an address, perhaps with spaces around it and a port after it. */
function parseEntry(entry: string): Address | undefined {
	const text = entry.trim();
	if (text.length > LONGEST) {
		return undefined;
	}
	const bracketed = /^\[([^\]]*:[^\]]*)\](?::\d{1,5})?$/.exec(text);
	const withPort = /^([\d.]+):\d{1,5}$/.exec(text);
	return parseAddress(bracketed?.[1] ?? withPort?.[1] ?? text);
}

function addressText({ family, bits }: Address): string {
	if (family === 4) {
		return [24n, 16n, 8n, 0n].map((shift) => String((bits >> shift) & 0xffn)).join('.');
	}
	const groups = Array.from({ length: 8 }, (_, at) =>
		((bits >> BigInt(112 - at * 16)) & 0xffffn).toString(16)
	);
	// The first of the longest runs of two or more zero groups becomes `::`.
	const runs = [...groups.join(':').matchAll(/(?<![^:])0(?::0)+(?![^:])/g)];
	const longest = runs.reduce<RegExpExecArray | undefined>(
		(best, run) => (best === undefined || run[0].length > best[0].length ? run : best),
		undefined
	);
	const whole = groups.join(':');
	return longest === undefined
		? whole
		: `${whole.slice(0, longest.index).replace(/:$/, '')}::${whole
				.slice(longest.index + longest[0].length)
				.replace(/^:/, '')}`;
}

/**
 * What the limits count an address by: an IPv6 address by its first 64 bits, because one connection
 * is handed all the rest and could use a new address for every try. The audit log keeps the whole one.
 */
export function limitKey(address: string): string {
	const parsed = parseAddress(address);
	if (parsed === undefined || parsed.family === 4) {
		return address;
	}
	return `${addressText({ family: 6, bits: (parsed.bits >> 64n) << 64n })}/64`;
}

const single = (address: Address): AddressRange => ({
	...address,
	prefix: WIDTH[address.family]
});

/** Whether `outer` holds all of `inner`. */
export function covers(outer: AddressRange, inner: AddressRange): boolean {
	const beyond = BigInt(WIDTH[outer.family] - outer.prefix);
	return (
		outer.family === inner.family &&
		outer.prefix <= inner.prefix &&
		outer.bits >> beyond === inner.bits >> beyond
	);
}

export type ParsedRange =
	| { kind: 'range'; range: AddressRange }
	| { kind: 'refused'; reason: 'not-an-address' | 'too-wide' };

/** An address, or a range such as `172.18.0.0/16`, as an admin types it. */
export function parseRange(text: string): ParsedRange {
	const notAnAddress = { kind: 'refused', reason: 'not-an-address' } as const;
	const [base = '', prefixText, ...more] = text.trim().split('/');
	const address = parseAddress(base);
	if (address === undefined || more.length > 0) {
		return notAnAddress;
	}
	if (prefixText === undefined) {
		return { kind: 'range', range: single(address) };
	}
	const typed = Number(prefixText);
	if (!BYTE.test(prefixText) || typed > (base.includes(':') ? 128 : 32)) {
		return notAnAddress;
	}
	// An IPv4 range written as IPv6 counts from the 96 bits in front of it.
	const prefix = base.includes(':') && address.family === 4 ? typed - 96 : typed;
	if (prefix < WIDEST[address.family]) {
		return { kind: 'refused', reason: 'too-wide' };
	}
	const beyond = BigInt(WIDTH[address.family] - prefix);
	return {
		kind: 'range',
		range: { family: address.family, bits: (address.bits >> beyond) << beyond, prefix }
	};
}

const PRIVATE: readonly AddressRange[] = [
	{ family: 4, bits: 0x0a00_0000n, prefix: 8 },
	{ family: 4, bits: 0xac10_0000n, prefix: 12 },
	{ family: 4, bits: 0xc0a8_0000n, prefix: 16 },
	{ family: 4, bits: 0x7f00_0000n, prefix: 8 },
	{ family: 6, bits: 1n, prefix: 128 },
	// fc00::/7 and fe80::/10
	{ family: 6, bits: 0xfcn << 120n, prefix: 7 },
	{ family: 6, bits: 0xfe80n << 112n, prefix: 10 }
];

/** An address inside someone's own network, where a reverse proxy usually is. */
export function isPrivateAddress(address: string): boolean {
	const parsed = parseAddress(address);
	return parsed !== undefined && PRIVATE.some((range) => covers(range, single(parsed)));
}

export function rangeText(range: AddressRange): string {
	const text = addressText(range);
	return range.prefix === WIDTH[range.family] ? text : `${text}/${String(range.prefix)}`;
}

/** Whose address a request came from, and what the header says lies behind it. */
export type ClientTrace = {
	/** The address to record. */
	address: string;
	/**
	 * `claimed`: trusting `address` too would record the claim's address instead. `by` says whether
	 * `address` opened the connection itself, or a proxy that is trusted passed it on.
	 */
	claim:
		{ kind: 'none' } | { kind: 'claimed'; address: string; by: 'connection' | 'trusted-proxy' };
};

/** SPEC-PROXY rule 2: from the connection, back through X-Forwarded-For while each is trusted. */
function walk(
	connection: Address,
	entries: readonly string[],
	isTrusted: (address: Address) => boolean
): Address {
	let reached = connection;
	for (const entry of entries.toReversed()) {
		const next = isTrusted(reached) ? parseEntry(entry) : undefined;
		if (next === undefined) {
			break;
		}
		reached = next;
	}
	return reached;
}

/** `connection` is undefined when the client hung up before its address was read. */
export function traceClient(
	connection: string | undefined,
	forwardedFor: string | null,
	trusted: readonly AddressRange[]
): ClientTrace {
	const opened = connection === undefined ? undefined : parseAddress(connection);
	if (opened === undefined) {
		return { address: connection ?? 'unknown', claim: { kind: 'none' } };
	}
	const entries = forwardedFor === null ? [] : forwardedFor.split(',');
	const isTrusted = (address: Address): boolean =>
		trusted.some((range) => covers(range, single(address)));
	const reached = walk(opened, entries, isTrusted);
	const address = addressText(reached);
	const beyond = addressText(
		walk(
			opened,
			entries,
			(candidate) => isTrusted(candidate) || covers(single(reached), single(candidate))
		)
	);
	return {
		address,
		claim:
			beyond === address
				? { kind: 'none' }
				: {
						kind: 'claimed',
						address: beyond,
						by: isTrusted(opened) ? 'trusted-proxy' : 'connection'
					}
	};
}

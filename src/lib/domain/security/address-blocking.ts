/**
 * When an address that attacks is blocked, and for how long (SPEC-SECURITY-TAB 3): **security
 * work**. Browser-safe: the page explains the rules with the numbers the server uses.
 */
export const ADDRESS_BLOCKING_MODES = ['off', 'watch', 'on'] as const;

export type AddressBlockingMode = (typeof ADDRESS_BLOCKING_MODES)[number];

/** What the server refuses, as Settings → Security counts it. */
export const REFUSAL_KINDS = [
	'probe',
	'malformed',
	'too-large',
	'too-many',
	'unknown-address',
	'account-paused',
	'address-paused',
	'blocked'
] as const;

export type RefusalKind = (typeof REFUSAL_KINDS)[number];

export function isRefusalKind(kind: string): kind is RefusalKind {
	return REFUSAL_KINDS.some((known) => known === kind);
}

export function refusalLabel(kind: RefusalKind): string {
	switch (kind) {
		case 'probe':
			return 'Tried a scanner path';
		case 'malformed':
			return 'Sent a malformed request';
		case 'too-large':
			return 'Sent too much';
		case 'too-many':
			return 'Asked too often';
		case 'unknown-address':
			return 'Asked for a page that does not exist';
		case 'account-paused':
			return 'Guessed at one account';
		case 'address-paused':
			return 'Guessed passwords, codes or links';
		case 'blocked':
			return 'Refused while blocked';
	}
}

/** Points in `POINTS_WINDOW_MS` that make a block. */
export const BLOCK_AT_POINTS = 10;
export const POINTS_WINDOW_MS = 10 * 60_000;

/** An account's pause is worth little: people do mistype. */
export function pointsFor(kind: RefusalKind): number {
	switch (kind) {
		case 'probe':
		case 'malformed':
			return 4;
		case 'too-large':
			return 2;
		case 'too-many':
		case 'unknown-address':
		case 'account-paused':
			return 1;
		case 'address-paused':
			return BLOCK_AT_POINTS;
		// Asking again while blocked neither lengthens the block nor earns the next one.
		case 'blocked':
			return 0;
	}
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LONGEST_BLOCK_MS = 7 * 24 * HOUR;
const BLOCK_MS = [MINUTE, 5 * MINUTE, 30 * MINUTE, 4 * HOUR, 24 * HOUR] as const;

/** Earlier blocks count for this long. */
export const STEPS_WINDOW_MS = 30 * 24 * HOUR;

/** How long a block lasts for an address that already had `earlier` of them. */
export function blockMs(earlier: number): number {
	return BLOCK_MS[earlier] ?? LONGEST_BLOCK_MS;
}

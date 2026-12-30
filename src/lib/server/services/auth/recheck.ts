import { COMMAND_LIMITS } from '#lib/domain/commands/commands.ts';
import type { ChangeProof, RecheckNeeded } from '#lib/domain/auth/sign-in-check.ts';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import type { RecheckRequest } from '#lib/schemas/auth/recheck.ts';
import type { AppDatabase, Queryable } from '../../database/connection.ts';
import {
	answeredWithin,
	proofOf,
	reconfirmSignIn,
	SIGN_IN_AGAIN,
	signInCheck
} from './recent-sign-in.ts';

/**
 * Asking who is there again, before it matters (SPEC-RECHECK part A): **security work**. One
 * stolen or forgotten console session must not open machines for days, nor make itself
 * permanent. Everything that asks goes through here, so the windows and words are in one place:
 *
 * - `opening` a terminal, desktop or files session, or making a share link: within 12 hours.
 * - a security `change`: an answer typed within 10 minutes in this browser session (RC11); signing
 *   in alone does not count, except for someone with no password, who can only sign in again.
 * - `consent` to an AI assistant: every time (RC14), because another program opens that page.
 * - a `command` run or approval (SPEC-COMMANDS C10), and a provider `link`: within 10 minutes.
 */

const OPENING_WITHIN_MS = 12 * 60 * 60_000;

type Purpose = 'opening' | 'change' | 'consent' | 'command' | 'link';

/** Who is asking from the console: the person, and the session their browser holds. */
export type ConsoleCaller = { user: ConsoleUser; sessionToken: string };

export type RecheckRefused = {
	kind: 'recheck';
	status: 403;
	message: string;
	needed: RecheckNeeded;
};

/** Refused outright: too many wrong answers, so nothing is asked for now. */
type Paused = { kind: 'refused'; status: 429; message: string };

const STALE: Record<Purpose, string> = {
	opening: 'You last signed in more than 12 hours ago.',
	change: 'This change needs to know it is you.',
	consent: 'This change needs to know it is you.',
	command: 'You signed in more than 10 minutes ago.',
	link: 'You signed in more than 10 minutes ago.'
};

const TO_DO: Record<Purpose, string> = {
	opening: 'to open this',
	change: 'to make it',
	consent: 'to make it',
	command: 'to run it',
	link: 'to link it'
};

function messageFor(purpose: Purpose, ask: RecheckNeeded['ask']): string {
	switch (ask) {
		case 'password':
			return `${STALE[purpose]} Type your password ${TO_DO[purpose]}.`;
		case 'code':
			return `${STALE[purpose]} Type a code from your authenticator app ${TO_DO[purpose]}.`;
		case 'sign-in-again':
			return purpose === 'command'
				? SIGN_IN_AGAIN
				: `${STALE[purpose]} Sign out and sign in again ${TO_DO[purpose]}.`;
	}
}

function needed(purpose: Purpose, ask: RecheckNeeded['ask'], message: string): RecheckRefused {
	return {
		kind: 'recheck',
		status: 403,
		message,
		needed: { ask, answer: purpose === 'opening' ? 'first' : 'with-request' }
	};
}

/** Before opening a session or making a share link: undefined to go ahead. */
export function openingRefusal(
	database: Queryable,
	caller: ConsoleCaller,
	now: number
): RecheckRefused | undefined {
	const check = signInCheck(database, caller.sessionToken, caller.user.id, OPENING_WITHIN_MS, now);
	return check.kind === 'recent'
		? undefined
		: needed('opening', check.kind, messageFor('opening', check.kind));
}

type Asking = ConsoleCaller & {
	database: AppDatabase;
	secretsKey: Buffer;
	ip: string;
	now: number;
};

/** Whether this can go ahead with no answer at all. */
function alreadyProved(
	asking: ConsoleCaller & { database: Queryable; now: number },
	purpose: Purpose
): boolean {
	const { database, user, sessionToken, now } = asking;
	const withinMs = purpose === 'opening' ? OPENING_WITHIN_MS : COMMAND_LIMITS.recentSignInMs;
	const recent = () =>
		signInCheck(database, sessionToken, user.id, withinMs, now).kind === 'recent';
	switch (purpose) {
		case 'opening':
		case 'command':
		case 'link':
			return recent();
		case 'change':
			return proofOf(database, user.id) === 'sign-in-again'
				? recent()
				: answeredWithin(database, sessionToken, withinMs, now);
		case 'consent':
			return proofOf(database, user.id) === 'sign-in-again' && recent();
	}
}

/** What the consent page asks for beside Allow, which `recheckRefusal` then checks. */
export function consentProof(database: Queryable, caller: ConsoleCaller, now: number): ChangeProof {
	if (alreadyProved({ ...caller, database, now }, 'consent')) {
		return { kind: 'none' };
	}
	const ask = proofOf(database, caller.user.id);
	return { kind: ask, message: messageFor('consent', ask) };
}

/** Checks the answer the request carried: undefined to go ahead, else what to say and ask. */
export async function recheckRefusal(
	asking: Asking,
	purpose: Purpose,
	given: RecheckRequest
): Promise<RecheckRefused | Paused | undefined> {
	if (alreadyProved(asking, purpose)) {
		return undefined;
	}
	const { database, secretsKey, user, sessionToken, ip, now } = asking;
	const ask = proofOf(database, user.id);
	if (ask === 'sign-in-again' || given.kind === 'none') {
		return needed(purpose, ask, messageFor(purpose, ask));
	}
	const confirmed = await reconfirmSignIn(
		database,
		secretsKey,
		{ token: sessionToken, userId: user.id, recheck: given, ip },
		now
	);
	if (confirmed.kind === 'confirmed') {
		return undefined;
	}
	return confirmed.status === 429
		? { kind: 'refused', status: 429, message: confirmed.message }
		: needed(purpose, ask, confirmed.message);
}

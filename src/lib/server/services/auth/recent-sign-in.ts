import { eq } from 'drizzle-orm';
import type { SignInCheck } from '#lib/domain/auth/sign-in-check.ts';
import { consoleSessions } from '../../database/schema.ts';
import type { AppDatabase, Queryable } from '../../database/connection.ts';
import { recordAudit } from '../audit/audit.ts';
import { findUserById } from '../users/users.ts';
import { verifyPassword } from './passwords.ts';
import { hashSessionToken } from './sessions.ts';
import { clearSignInFailures, forgetAttempt } from './sign-in-limits.ts';
import {
	beginAttempt,
	isTwoFactorOn,
	isUsedCode,
	recordRefusedAttempt,
	verifySecondFactor,
	type AttemptContext
} from './two-factor.ts';

/**
 * Recent sign-in (SPEC-COMMANDS C10), for anything that should not run on a browser someone
 * walked away from. The sign-in itself is the first check (`createdAt`): a password or a fresh
 * single sign-on. After that, typing the password again in the same session is (`reconfirmedAt`),
 * or, with two-factor on, a code from the authenticator app instead (SPEC-TWO-FACTOR 2.7): it is
 * the factor a walk-up person lacks, while the browser may fill the password in for them.
 * Recovery codes are not accepted here. Wrong answers pause it as they do the sign-in page
 * (SPEC-SIGN-IN S4), but count apart: a stranger guessing there never pauses someone signed in,
 * nor the other way round (SPEC-SECURITY-HARDENING A3).
 */

const WRONG_PASSWORD = 'That password is not right.';
const WRONG_CODE =
	'That code is not right. Type the 6-digit code your authenticator app shows now. Lost your phone? Sign out, then sign in with a recovery code.';
const USED_CODE = 'You have already used that code. Wait for your app to show the next one.';
export const SIGN_IN_AGAIN =
	'You signed in more than 10 minutes ago. Sign out and sign in again, then run it.';

/** When this session signed in, and last had an answer typed; undefined for an unknown session. */
function checksOf(database: Queryable, token: string) {
	return database
		.select({ createdAt: consoleSessions.createdAt, reconfirmedAt: consoleSessions.reconfirmedAt })
		.from(consoleSessions)
		.where(eq(consoleSessions.idHash, hashSessionToken(token)))
		.get();
}

/** When this session last proved who is at the browser; undefined for an unknown session. */
function lastCheckAt(database: Queryable, token: string): number | undefined {
	const row = checksOf(database, token);
	if (row === undefined) {
		return undefined;
	}
	return Math.max(row.createdAt.getTime(), row.reconfirmedAt?.getTime() ?? 0);
}

/**
 * Whether a right password or code was typed in this session within `withinMs`. Signing in alone
 * does not count (SPEC-RECHECK RC12).
 */
export function answeredWithin(
	database: Queryable,
	token: string,
	withinMs: number,
	now: number
): boolean {
	const at = checksOf(database, token)?.reconfirmedAt?.getTime();
	return at !== undefined && now - at <= withinMs;
}

/** Whether the session behind `token` checked who it is within `withinMs`, and if not, how it can. */
export function signInCheck(
	database: Queryable,
	token: string,
	userId: string,
	withinMs: number,
	now: number
): SignInCheck {
	const at = lastCheckAt(database, token);
	if (at !== undefined && now - at <= withinMs) {
		return { kind: 'recent' };
	}
	return { kind: proofOf(database, userId) };
}

/**
 * What this person can give to prove it is them: a code with two-factor on, else their password.
 * With neither, only a fresh sign-in.
 */
export function proofOf(
	database: Queryable,
	userId: string
): 'password' | 'code' | 'sign-in-again' {
	if (isTwoFactorOn(database, userId)) {
		return 'code';
	}
	const user = findUserById(database, userId);
	return user === undefined || user.passwordHash === null ? 'sign-in-again' : 'password';
}

export type Reconfirmed =
	{ kind: 'confirmed' } | { kind: 'refused'; status: 403 | 429; message: string };

/** What the person typed for the check: their password, or a code with two-factor on. */
export type Recheck = { kind: 'password'; password: string } | { kind: 'code'; code: string };

/**
 * Checks it is still the person, for this session: the password, or with two-factor on an
 * authenticator code. A wrong answer counts against their email and address (pauses after 5
 * and 20); a code already used is refused without counting; a right one clears their failures and makes the session recent.
 */
export async function reconfirmSignIn(
	database: AppDatabase,
	secretsKey: Buffer,
	attempt: { token: string; userId: string; recheck: Recheck; ip: string },
	now: number
): Promise<Reconfirmed> {
	const user = findUserById(database, attempt.userId);
	const twoFactor = isTwoFactorOn(database, attempt.userId);
	if (user === undefined || (user.passwordHash === null && !twoFactor)) {
		return { kind: 'refused', status: 403, message: SIGN_IN_AGAIN };
	}
	const trying: AttemptContext = {
		ip: attempt.ip,
		counter: 'signed-in',
		method: twoFactor ? 'authenticator code check' : 'password check'
	};
	const attempted = beginAttempt(database, user, trying, now);
	if (attempted.kind === 'refused') {
		return { kind: 'refused', status: 429, message: attempted.message };
	}
	const recheck = attempt.recheck;
	if (twoFactor) {
		const right =
			recheck.kind === 'code' &&
			verifySecondFactor(database, secretsKey, user.id, recheck.code, 'code-only', now).kind ===
				'code';
		if (
			!right &&
			recheck.kind === 'code' &&
			isUsedCode(database, secretsKey, user.id, recheck.code, now)
		) {
			// Whoever typed it had the right code, so it is not a guess to count (RC13).
			forgetAttempt(database, attempted.id);
			return { kind: 'refused', status: 403, message: USED_CODE };
		}
		if (!right) {
			recordRefusedAttempt(database, user, trying, 'wrong-code', now);
			return { kind: 'refused', status: 403, message: WRONG_CODE };
		}
	} else {
		const right =
			recheck.kind === 'password' &&
			user.passwordHash !== null &&
			(await verifyPassword(user.passwordHash, recheck.password));
		if (!right) {
			recordRefusedAttempt(database, user, trying, 'wrong-password', now);
			return { kind: 'refused', status: 403, message: WRONG_PASSWORD };
		}
	}
	database.transaction((transaction) => {
		clearSignInFailures(transaction, user.email, ['signed-in']);
		transaction
			.update(consoleSessions)
			.set({ reconfirmedAt: new Date(now) })
			.where(eq(consoleSessions.idHash, hashSessionToken(attempt.token)))
			.run();
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: user.id },
				kind: twoFactor ? 'code-confirmed' : 'password-confirmed',
				target: user.email,
				machineId: null,
				detail: { ip: attempt.ip }
			},
			now
		);
	});
	return { kind: 'confirmed' };
}

import { COMMAND_LIMITS } from '#lib/domain/commands/commands.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { recordAudit } from '../audit/audit.ts';
import { findUserById, setPasswordHash, userView, type UserChange } from '../users/users.ts';
import { endOtherAccess } from './end-access.ts';
import { usePasswordLinks } from './password-links.ts';
import { hashPassword, verifyPassword } from './passwords.ts';
import { signInCheck } from './recent-sign-in.ts';
import { signOutOtherSessions } from './sessions.ts';
import { clearSignInFailures, forgetAttempt } from './sign-in-limits.ts';
import {
	beginAttempt,
	isTwoFactorOn,
	recordRefusedAttempt,
	type AttemptContext
} from './two-factor.ts';

/**
 * Changing your own password (SPEC-PHONE-SESSIONS part G): **security work**. Someone at a
 * browser left signed in must not be able to take the account over, so it needs the current
 * password, checked and counted like every check of someone already signed in. An account with
 * none has nothing to type: only a sign-in within the last 10 minutes will do. Resetting a
 * member's is `setPassword` in member-password.ts; neither stands in for the other.
 */

/** What the person gave: their current password, or that they have none. */
export type CurrentPassword = { kind: 'password'; password: string } | { kind: 'none-set' };

export async function setOwnPassword(
	database: AppDatabase,
	attempt: {
		/** The console session making the change: the one that stays. */
		token: string;
		userId: string;
		current: CurrentPassword;
		password: string;
		ip: string;
	},
	now: number
): Promise<UserChange> {
	const user = findUserById(database, attempt.userId);
	if (user === undefined) {
		return { kind: 'refused', status: 404, message: 'No user with this id.' };
	}
	const trying: AttemptContext = {
		ip: attempt.ip,
		counter: 'signed-in',
		method: 'password change'
	};
	if (user.passwordHash === null) {
		const check = signInCheck(database, attempt.token, user.id, COMMAND_LIMITS.recentSignInMs, now);
		if (check.kind !== 'recent') {
			return {
				kind: 'refused',
				status: 403,
				message:
					'You signed in more than 10 minutes ago. Sign out and sign in again, then set a password.'
			};
		}
	} else {
		if (attempt.current.kind === 'none-set') {
			return { kind: 'refused', status: 403, message: 'Type your current password.' };
		}
		const attempted = beginAttempt(database, user, trying, now);
		if (attempted.kind === 'refused') {
			return { kind: 'refused', status: 429, message: attempted.message };
		}
		if (!(await verifyPassword(user.passwordHash, attempt.current.password))) {
			recordRefusedAttempt(database, user, trying, 'wrong-password', now);
			return { kind: 'refused', status: 403, message: 'Your current password is not right.' };
		}
		forgetAttempt(database, attempted.id);
	}
	const passwordHash = await hashPassword(attempt.password);
	return database.transaction((transaction) => {
		// Hashing takes a moment: a reset or a disabling made meanwhile wins.
		const latest = findUserById(transaction, user.id);
		if (latest?.passwordHash !== user.passwordHash || latest.disabledAt !== null) {
			return {
				kind: 'refused',
				status: 409,
				message: 'Your account changed while this was being saved. Sign in again.'
			};
		}
		setPasswordHash(transaction, user.id, passwordHash);
		usePasswordLinks(transaction, user.id, now);
		// As at sign-in, a right password alone clears no failures while a code is still asked for.
		if (!isTwoFactorOn(transaction, user.id)) {
			clearSignInFailures(transaction, user.email, ['signed-in']);
		}
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: user.id },
				kind: 'user-password-set',
				target: user.email,
				machineId: null,
				detail: { how: 'changed their own', ip: attempt.ip }
			},
			now
		);
		signOutOtherSessions(transaction, attempt.token, user, now);
		endOtherAccess(transaction, user.id, now);
		return { kind: 'done', user: userView(transaction, user.id) };
	});
}

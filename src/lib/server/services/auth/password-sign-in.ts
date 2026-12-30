import type { ConsoleUser } from '#lib/domain/users/user.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { recordAudit } from '../audit/audit.ts';
import { findUserByEmail, toConsoleUser } from '../users/users.ts';
import type { SignInClient } from './client.ts';
import { verifyDecoy, verifyPassword } from './passwords.ts';
import type { StartedSession } from './sessions.ts';
import { startChallenge, type StartedChallenge } from './sign-in-challenges.ts';
import { notePaused } from './paused-attempts.ts';
import { countAttempt, forgetAttempt, PAUSED, pauseAudited } from './sign-in-limits.ts';
import { finishSignIn, secondStepFor } from './sign-in-steps.ts';

/**
 * Password sign-in (SPEC-SIGN-IN S3, S4, S11). Every refusal for a wrong
 * email, wrong password, no password or a disabled account gives the same
 * message, so the reply never says which part was wrong. Admins can always
 * use a password (break-glass); anyone else only if an admin set one. With a
 * second step to go (SPEC-TWO-FACTOR 2.2) a right password starts a challenge,
 * not a session, and clears no failed attempts.
 */
export const WRONG_DETAILS = 'That email and password do not match an account here.';

export type PasswordSignIn =
	| { kind: 'signed-in'; user: ConsoleUser; session: StartedSession }
	| { kind: 'second-step'; challenge: StartedChallenge }
	| { kind: 'refused'; message: string };

export async function signInWithPassword(
	database: AppDatabase,
	attempt: { email: string; password: string; remember: boolean },
	client: SignInClient,
	now: number
): Promise<PasswordSignIn> {
	const email = attempt.email.trim().toLowerCase();
	const attempted = countAttempt(database, { email, address: client.ip, counter: 'sign-in' }, now);
	if (attempted.kind === 'paused') {
		notePaused(database, { email, ip: client.ip, counter: 'sign-in' }, attempted, now);
		if (!pauseAudited(database, { email, address: client.ip }, attempted)) {
			recordAudit(
				database,
				{
					actor: { kind: 'system' },
					kind: 'sign-in-failed',
					target: email,
					machineId: null,
					detail: { method: 'password', reason: `paused-${attempted.by}`, ip: client.ip }
				},
				now
			);
		}
		return { kind: 'refused', message: PAUSED };
	}

	const found = findUserByEmail(database, email);
	const right =
		found !== undefined && found.passwordHash !== null
			? await verifyPassword(found.passwordHash, attempt.password)
			: await verifyDecoy(attempt.password);
	// Read again: checking takes a while, and a new password or a disabled account set meanwhile wins.
	const user = findUserByEmail(database, email);
	const matches = right && user?.passwordHash === found?.passwordHash;

	if (user === undefined || !matches || user.disabledAt !== null) {
		const reason =
			user === undefined
				? 'unknown-email'
				: user.passwordHash === null
					? 'no-password'
					: !matches
						? 'wrong-password'
						: 'disabled';
		recordAudit(
			database,
			{
				actor: user === undefined ? { kind: 'system' } : { kind: 'user', userId: user.id },
				kind: 'sign-in-failed',
				target: email,
				machineId: null,
				detail: { method: 'password', reason, ip: client.ip }
			},
			now
		);
		return { kind: 'refused', message: WRONG_DETAILS };
	}

	const step = secondStepFor(database, user);
	if (step !== 'none') {
		forgetAttempt(database, attempted.id);
		return {
			kind: 'second-step',
			challenge: startChallenge(
				database,
				user.id,
				step,
				{ method: 'password', remember: attempt.remember },
				client,
				now
			)
		};
	}
	const session = database.transaction((transaction) =>
		finishSignIn(transaction, user, 'password', attempt.remember, client, now)
	);
	return { kind: 'signed-in', user: toConsoleUser(user), session };
}

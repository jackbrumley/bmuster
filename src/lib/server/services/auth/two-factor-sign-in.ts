import type { TwoFactorKey } from '#lib/domain/auth/two-factor.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { findUserById, type UserRow } from '../users/users.ts';
import type { SignInClient } from './client.ts';
import type { StartedSession } from './sessions.ts';
import { findChallenge, type FirstStep, type SignInStep } from './sign-in-challenges.ts';
import { finishSignIn } from './sign-in-steps.ts';
import {
	confirmTotpSetUp,
	beginAttempt,
	recordRecoveryCodeUse,
	recordRefusedAttempt,
	startTotpSetUp,
	verifySecondFactor,
	type AttemptContext
} from './two-factor.ts';

/**
 * The two step pages after a right password, or a provider's word (SPEC-TWO-FACTOR 2.4, 2.5). Each needs the
 * challenge cookie for its own step; an expired, used or unknown one is `timed-out`, and the
 * page sends the person back to sign in.
 */

const WRONG_CODE = 'That code is not right. Try the newest code from your app, or a recovery code.';

type Timed = { kind: 'timed-out' };

/**
 * The person behind a live challenge for this step, and how they began;
 * a disabled person has no challenge.
 */
function challengedUser(
	database: AppDatabase,
	token: string,
	step: SignInStep,
	now: number
): { user: UserRow; first: FirstStep } | undefined {
	const found = findChallenge(database, token, step, now);
	if (found.kind === 'none') {
		return undefined;
	}
	const user = findUserById(database, found.userId);
	// A paused account may sign in to read why, but nobody adds a way in to it (SPEC-RISKY-ACTIONS).
	if (user?.disabledAt !== null || (step === 'set-up' && user.pausedAt !== null)) {
		return undefined;
	}
	return { user, first: found.first };
}

/** The code step (TF5, TF6, TF10): an authenticator code or a recovery code. */
export function answerCodeStep(
	database: AppDatabase,
	secretsKey: Buffer,
	token: string,
	typed: string,
	client: SignInClient,
	now: number
): { kind: 'signed-in'; session: StartedSession } | Timed | { kind: 'refused'; message: string } {
	const challenged = challengedUser(database, token, 'code', now);
	if (challenged === undefined) {
		return { kind: 'timed-out' };
	}
	const { user, first } = challenged;
	const trying: AttemptContext = {
		ip: client.ip,
		counter: 'sign-in',
		method: 'authenticator code'
	};
	const attempted = beginAttempt(database, user, trying, now);
	if (attempted.kind === 'refused') {
		return { kind: 'refused', message: attempted.message };
	}
	return database.transaction((transaction) => {
		const answer = verifySecondFactor(
			transaction,
			secretsKey,
			user.id,
			typed,
			'code-or-recovery',
			now
		);
		switch (answer.kind) {
			case 'wrong':
				recordRefusedAttempt(transaction, user, trying, 'wrong-code', now);
				return { kind: 'refused', message: WRONG_CODE };
			case 'recovery':
				recordRecoveryCodeUse(transaction, user, 'signing in', answer.remaining, now);
				return {
					kind: 'signed-in',
					session: finishSignIn(
						transaction,
						user,
						`${first.method} and recovery code`,
						first.remember,
						client,
						now
					)
				};
			case 'code':
				return {
					kind: 'signed-in',
					session: finishSignIn(
						transaction,
						user,
						`${first.method} and authenticator code`,
						first.remember,
						client,
						now
					)
				};
		}
	});
}

/** What the set-up step shows (TF8, TF9): a new key each time it is opened. */
export function setUpStepKey(
	database: AppDatabase,
	secretsKey: Buffer,
	token: string,
	now: number
): { kind: 'key'; key: TwoFactorKey; email: string } | Timed {
	const challenged = challengedUser(database, token, 'set-up', now);
	if (challenged === undefined) {
		return { kind: 'timed-out' };
	}
	const { user } = challenged;
	const started = startTotpSetUp(database, secretsKey, user, now);
	// Refused only once it is on; the challenge was for set-up, so it has been used up.
	return started.kind === 'started'
		? { kind: 'key', key: started.key, email: user.email }
		: { kind: 'timed-out' };
}

/** The set-up step's first code: two-factor goes on, the session starts, codes shown once. */
export async function answerSetUpStep(
	database: AppDatabase,
	secretsKey: Buffer,
	token: string,
	typed: string,
	client: SignInClient,
	now: number
): Promise<
	| { kind: 'signed-in'; session: StartedSession; recoveryCodes: string[]; email: string }
	| Timed
	| { kind: 'refused'; message: string }
> {
	const challenged = challengedUser(database, token, 'set-up', now);
	if (challenged === undefined) {
		return { kind: 'timed-out' };
	}
	const { user, first } = challenged;
	const result = await confirmTotpSetUp(
		database,
		secretsKey,
		user,
		{ code: typed, proof: { kind: 'just-signed-in' } },
		{ ip: client.ip, where: 'sign-in' },
		now
	);
	if (result.kind === 'refused') {
		return { kind: 'refused', message: result.message };
	}
	const session = database.transaction((transaction) =>
		finishSignIn(
			transaction,
			user,
			`${first.method}, then set up two-factor`,
			first.remember,
			client,
			now
		)
	);
	return { kind: 'signed-in', session, recoveryCodes: result.recoveryCodes, email: user.email };
}

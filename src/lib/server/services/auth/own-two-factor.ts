import { COMMAND_LIMITS } from '#lib/domain/commands/commands.ts';
import type { CurrentPassword } from '#lib/domain/auth/sign-in-check.ts';
import type { AppDatabase } from '../../database/connection.ts';
import type { UserRow } from '../users/users.ts';
import { signInCheck } from './recent-sign-in.ts';
import { confirmTotpSetUp, type Refused } from './two-factor.ts';

/**
 * Turning two-factor on from the Account page (SPEC-TWO-FACTOR TF3): **security work**. It takes
 * the password, so that nobody at a browser left signed in can put their own app on the account.
 * Someone with no password has nothing to type, so only a sign-in within the last 10 minutes will
 * do (SPEC-ADMIN-SAFETY part 13), as for setting a first password.
 */
export async function turnOnOwnTwoFactor(
	database: AppDatabase,
	secretsKey: Buffer,
	user: UserRow,
	input: { token: string; current: CurrentPassword; code: string; ip: string },
	now: number
): Promise<{ kind: 'on'; recoveryCodes: string[] } | Refused> {
	const context = { ip: input.ip, where: 'account' } as const;
	if (user.passwordHash !== null) {
		const password = input.current.kind === 'password' ? input.current.password : '';
		const proof = { kind: 'password', password } as const;
		return confirmTotpSetUp(database, secretsKey, user, { code: input.code, proof }, context, now);
	}
	const check = signInCheck(database, input.token, user.id, COMMAND_LIMITS.recentSignInMs, now);
	if (check.kind !== 'recent') {
		return {
			kind: 'refused',
			status: 403,
			message: 'You signed in more than 10 minutes ago. Sign out and sign in again, then set it up.'
		};
	}
	const proof = { kind: 'just-signed-in' } as const;
	return confirmTotpSetUp(database, secretsKey, user, { code: input.code, proof }, context, now);
}

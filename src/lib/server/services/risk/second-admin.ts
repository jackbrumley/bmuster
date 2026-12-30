import { eq } from 'drizzle-orm';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import type { RecheckRequest } from '#lib/schemas/auth/recheck.ts';
import type { AppDatabase, Queryable } from '../../database/connection.ts';
import { totpAuthenticators } from '../../database/schema.ts';
import { reconfirmSignIn } from '../auth/recent-sign-in.ts';
import { otherActiveAdmins } from '../users/users.ts';

/**
 * Who may let a held action go ahead (SPEC-RISKY-ACTIONS "Holding", RA3): **security work**. Any
 * other admin. Someone who is the only admin may, with a new authenticator code: an intruder in
 * their browser session does not have one.
 */
export type Held = { requesterId: string; askedAt: number };

export function mayDecideHeld(
	database: Queryable,
	user: ConsoleUser,
	requesterId: string
): boolean {
	return (
		user.role === 'admin' &&
		(user.id !== requesterId || otherActiveAdmins(database, requesterId) === 0)
	);
}

export type ApprovalProof =
	| { kind: 'recent-sign-in' }
	/** Always, however recent the last one was. */
	| { kind: 'new-code' }
	| { kind: 'refused'; message: string };

/** What this admin has to show to approve. */
export function proofForHeld(database: Queryable, user: ConsoleUser, held: Held): ApprovalProof {
	if (!mayDecideHeld(database, user, held.requesterId)) {
		return { kind: 'refused', message: 'Another admin has to approve this.' };
	}
	if (user.id !== held.requesterId) {
		return { kind: 'recent-sign-in' };
	}
	const enabledAt = database
		.select({ enabledAt: totpAuthenticators.enabledAt })
		.from(totpAuthenticators)
		.where(eq(totpAuthenticators.userId, user.id))
		.get()?.enabledAt;
	// One set up after the action was held could be the intruder's own.
	return enabledAt !== undefined && enabledAt !== null && enabledAt.getTime() < held.askedAt
		? { kind: 'new-code' }
		: {
				kind: 'refused',
				message:
					'You are the only admin, so you approve this with a code from your authenticator app. Turn on two-factor sign-in on your Account page, or add another admin, and then ask again.'
			};
}

/** Checks the only admin's new code; undefined when it is right. */
export async function newCodeRefusal(
	context: {
		database: AppDatabase;
		secretsKey: Buffer;
		user: ConsoleUser;
		sessionToken: string;
		ip: string;
		now: number;
	},
	recheck: RecheckRequest
): Promise<{ kind: 'refused'; status: 403 | 429; message: string } | undefined> {
	if (recheck.kind !== 'code') {
		return {
			kind: 'refused',
			status: 403,
			message: 'Type a new code from your authenticator app to approve your own action.'
		};
	}
	const confirmed = await reconfirmSignIn(
		context.database,
		context.secretsKey,
		{ token: context.sessionToken, userId: context.user.id, recheck, ip: context.ip },
		context.now
	);
	return confirmed.kind === 'confirmed' ? undefined : confirmed;
}

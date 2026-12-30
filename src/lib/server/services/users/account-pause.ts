import { eq } from 'drizzle-orm';
import type { AppDatabase, Queryable } from '../../database/connection.ts';
import { consoleSessions, users } from '../../database/schema.ts';
import { endOtherAccess } from '../auth/end-access.ts';
import { recordAudit } from '../audit/audit.ts';
import { serverLog } from '../logs/server-log.ts';
import { alertAdmins, type ChangedBy } from '../notifications/security-alerts.ts';
import { findUserByEmail, findUserById, mayAct, otherActiveAdmins, type UserRow } from './users.ts';

/**
 * Pausing an account until another admin has looked (SPEC-RISKY-ACTIONS part 2): **security
 * work**. The row is what stops it: every way to act asks `mayAct`. It keeps groups, links and
 * settings. What is running already ends through the listener, at once, and through the regular
 * checks a few seconds later if that fails.
 */
let whenStopped: (userId: string) => void = () => undefined;

/** Start-up: what ends the running sessions of someone who was just stopped. */
export function onAccountStopped(listener: (userId: string) => void): void {
	whenStopped = listener;
}

export type Stopped = 'paused' | 'signed-out' | 'already';

/** `reason` is shown to admins: which rule, never what was typed. */
export function pauseAccount(
	database: AppDatabase,
	userId: string,
	reason: string,
	ip: string,
	now: number
): Stopped {
	const stopped = database.transaction((transaction): Stopped => {
		const row = findUserById(transaction, userId);
		if (!mayAct(row)) {
			return 'already';
		}
		// The last admin who can act is never locked out: they sign in again, with two-factor.
		const last = row.role === 'admin' && otherActiveAdmins(transaction, userId) === 0;
		if (last) {
			transaction.delete(consoleSessions).where(eq(consoleSessions.userId, userId)).run();
			// An assistant, a token or a share link an intruder made would go on without them.
			endOtherAccess(transaction, userId, now);
		} else {
			transaction
				.update(users)
				.set({ pausedAt: new Date(now), pausedReason: reason })
				.where(eq(users.id, userId))
				.run();
		}
		recordAudit(
			transaction,
			{
				actor: { kind: 'system' },
				kind: 'account-paused',
				target: row.email,
				machineId: null,
				detail: { reason, ip, ...(last ? { instead: 'signed out: the only admin' } : {}) }
			},
			now
		);
		alertAdmins(
			transaction,
			{ kind: last ? 'account-signed-out' : 'account-paused', person: row.name, reason },
			{ kind: 'stranger', ip },
			now
		);
		return last ? 'signed-out' : 'paused';
	});
	if (stopped !== 'already') {
		try {
			whenStopped(userId);
		} catch (caught) {
			serverLog(
				'error',
				'sessions',
				`Could not end a paused account's sessions: ${String(caught)}`
			);
		}
	}
	return stopped;
}

export type Resumed =
	{ kind: 'resumed'; email: string } | { kind: 'refused'; status: 404 | 409; message: string };

function resume(
	database: Queryable,
	row: UserRow | undefined,
	source: ({ kind: 'user' } & ChangedBy) | { kind: 'command-line' },
	note: string,
	now: number
): Resumed {
	if (row === undefined) {
		return { kind: 'refused', status: 404, message: 'No account like that.' };
	}
	if (row.pausedAt === null) {
		return { kind: 'refused', status: 409, message: `${row.name} is not paused.` };
	}
	database
		.update(users)
		.set({ pausedAt: null, pausedReason: null })
		.where(eq(users.id, row.id))
		.run();
	recordAudit(
		database,
		{
			actor: source.kind === 'user' ? { kind: 'user', userId: source.userId } : { kind: 'system' },
			kind: 'account-resumed',
			target: row.email,
			machineId: null,
			detail: source.kind === 'user' ? { note } : { source: 'the server command line' }
		},
		now
	);
	alertAdmins(database, { kind: 'account-resumed', person: row.name }, source, now);
	return { kind: 'resumed', email: row.email };
}

/** Another admin lets the account work again; the note goes to Activity. */
export function resumeAccount(
	database: AppDatabase,
	by: ChangedBy,
	userId: string,
	note: string,
	now: number
): Resumed {
	if (by.userId === userId) {
		return { kind: 'refused', status: 409, message: 'Another admin has to do this.' };
	}
	return database.transaction((transaction) =>
		resume(transaction, findUserById(transaction, userId), { kind: 'user', ...by }, note, now)
	);
}

/** `bmuster-server resume-account --email <email>`: when no other admin can. */
export function resumeAccountFromHost(database: AppDatabase, email: string, now: number): Resumed {
	return database.transaction((transaction) =>
		resume(
			transaction,
			findUserByEmail(transaction, email.trim()),
			{ kind: 'command-line' },
			'',
			now
		)
	);
}

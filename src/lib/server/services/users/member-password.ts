import type { AppDatabase } from '../../database/connection.ts';
import { recordAudit } from '../audit/audit.ts';
import { endOtherAccess } from '../auth/end-access.ts';
import { hashPassword } from '../auth/passwords.ts';
import { endSessionsForUser } from '../auth/sessions.ts';
import { alertAdmins, type ChangedBy } from '../notifications/security-alerts.ts';
import { findUserById, setPasswordHash, userView, type UserChange } from './users.ts';

/**
 * An admin resets a member's password (S12). The member's sessions and all
 * else they have open end, so nothing made with the old password lingers. An admin's own is
 * changed with `setOwnPassword`, which asks for the current one, never here.
 */
export async function setPassword(
	database: AppDatabase,
	by: ChangedBy,
	userId: string,
	password: string,
	now: number
): Promise<UserChange> {
	const target = findUserById(database, userId);
	if (target === undefined) {
		return { kind: 'refused', status: 404, message: 'No user with this id.' };
	}
	if (target.id === by.userId) {
		return {
			kind: 'refused',
			status: 409,
			message: 'Changing your own password needs your current one.'
		};
	}
	if (target.role === 'admin') {
		return {
			kind: 'refused',
			status: 409,
			message: "Only a member's password can be reset. Admins change their own."
		};
	}
	const passwordHash = await hashPassword(password);
	return database.transaction((transaction) => {
		setPasswordHash(transaction, userId, passwordHash);
		endSessionsForUser(transaction, userId);
		endOtherAccess(transaction, userId, now);
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: by.userId },
				kind: 'user-password-set',
				target: target.email,
				machineId: null,
				detail: {}
			},
			now
		);
		alertAdmins(
			transaction,
			{ kind: 'password-reset', person: target.name },
			{ kind: 'user', ...by },
			now
		);
		return { kind: 'done', user: userView(transaction, userId) };
	});
}

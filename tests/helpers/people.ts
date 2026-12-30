import type { ChangedBy } from '#lib/server/services/notifications/security-alerts.ts';
import type { AppDatabase } from '#lib/server/database/connection.ts';
import type { ConsoleRole, ConsoleUser } from '#lib/domain/users/user.ts';
import type { SignInClient } from '#lib/server/services/auth/client.ts';
import { hashPassword } from '#lib/server/services/auth/passwords.ts';
import type { ConsoleCaller } from '#lib/server/services/auth/recheck.ts';
import { startSession } from '#lib/server/services/auth/sessions.ts';
import { insertUser, type UserRow } from '#lib/server/services/users/users.ts';

export const NOW = 1_794_000_000_000;

export const CLIENT: SignInClient = { ip: '192.0.2.10', userAgent: 'Vitest' };

export const PASSWORD = 'correct horse battery';

/** A user straight into the database, with a password unless `password` is null. */
export async function addTestUser(
	database: AppDatabase,
	options: { email: string; role: ConsoleRole; password: string | null }
): Promise<UserRow> {
	return insertUser(
		database,
		{
			name: options.email.split('@')[0] ?? options.email,
			email: options.email,
			role: options.role,
			passwordHash: options.password === null ? null : await hashPassword(options.password)
		},
		NOW
	);
}

/** This person at a browser they signed in on at `now`. */
export function signedIn(database: AppDatabase, user: ConsoleUser, now = NOW): ConsoleCaller {
	return { user, sessionToken: startSession(database, user.id, false, CLIENT, now).token };
}

/** The admin making a change, from a fixed address, as routes name them. */
export function changedBy(userId: string): ChangedBy {
	return { userId, ip: '192.0.2.7' };
}

/**
 * An admin in a database from before accounts could be paused (migration 0034), whose table has
 * fewer columns than `addTestUser` writes.
 */
export function addAdminBeforePauses(database: AppDatabase): ConsoleUser {
	const admin: ConsoleUser = {
		id: crypto.randomUUID(),
		name: 'ada',
		email: 'ada@example.com',
		role: 'admin'
	};
	database.$client
		.prepare('INSERT INTO users (id, name, email, role, created_at) VALUES (?, ?, ?, ?, ?)')
		.run(admin.id, admin.name, admin.email, admin.role, NOW);
	return admin;
}

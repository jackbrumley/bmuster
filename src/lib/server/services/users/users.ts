import { and, asc, count, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { ConsoleRole, ConsoleUser, UserView } from '#lib/domain/users/user.ts';
import type { InUseSince } from '#lib/domain/settings/donate-reminder.ts';
import { identityProviders, userIdentities, users } from '../../database/schema.ts';
import type { AppDatabase, Queryable } from '../../database/connection.ts';
import { recordAudit } from '../audit/audit.ts';
import { alertAdmins, type ChangedBy } from '../notifications/security-alerts.ts';
import { endSessionsForUser } from '../auth/sessions.ts';
import { endChallenges } from '../auth/sign-in-challenges.ts';

/** People who can sign in (SPEC-SIGN-IN S1, S12). Emails are kept in lower case. */
export type UserRow = typeof users.$inferSelect;

export function hasUsers(database: Queryable): boolean {
	return database.select({ id: users.id }).from(users).limit(1).get() !== undefined;
}

/**
 * When this server came into use: its first account's creation, made at setup
 * (SPEC-DONATE D2). Accounts are disabled, never deleted, so it never moves.
 */
export function inUseSince(database: Queryable): InUseSince {
	const first = database
		.select({ createdAt: users.createdAt })
		.from(users)
		.orderBy(asc(users.createdAt))
		.limit(1)
		.get();
	return first === undefined
		? { kind: 'not-set-up' }
		: { kind: 'at', ms: first.createdAt.getTime() };
}

export function findUserById(database: Queryable, id: string): UserRow | undefined {
	return database.select().from(users).where(eq(users.id, id)).get();
}

export function findUserByEmail(database: Queryable, email: string): UserRow | undefined {
	return database.select().from(users).where(eq(users.email, email.toLowerCase())).get();
}

/**
 * Whether someone may do anything at all: they are there, not disabled and not paused
 * (SPEC-RISKY-ACTIONS part 2). Whatever acts for a person without their browser asks this.
 */
export function mayAct(row: UserRow | undefined): row is UserRow {
	return row?.disabledAt === null && row.pausedAt === null;
}

/** Paused, and not disabled: an admin can let the account work again. */
export function isPaused(row: Pick<UserRow, 'disabledAt' | 'pausedAt'> | undefined): boolean {
	return row?.disabledAt === null && row.pausedAt !== null;
}

export function toConsoleUser(row: UserRow): ConsoleUser {
	return { id: row.id, name: row.name, email: row.email, role: row.role };
}

export type NewUser = {
	name: string;
	email: string;
	role: ConsoleRole;
	passwordHash: string | null;
};

/** Inserts a user. The caller audits it (setup, an admin, or a provider's auto-create). */
export function insertUser(database: Queryable, user: NewUser, now: number): UserRow {
	const row: UserRow = {
		id: crypto.randomUUID(),
		name: user.name,
		email: user.email.toLowerCase(),
		role: user.role,
		passwordHash: user.passwordHash,
		disabledAt: null,
		pausedAt: null,
		pausedReason: null,
		createdAt: new Date(now),
		lastSignInAt: null
	};
	database.insert(users).values(row).run();
	return row;
}

export function setPasswordHash(database: Queryable, userId: string, passwordHash: string): void {
	database.update(users).set({ passwordHash }).where(eq(users.id, userId)).run();
}

export function markSignedIn(database: Queryable, userId: string, now: number): void {
	database
		.update(users)
		.set({ lastSignInAt: new Date(now) })
		.where(eq(users.id, userId))
		.run();
}

/** Every user for the Users page, admins first, then by name. */
export function listUsers(database: Queryable): UserView[] {
	const rows = database.select().from(users).orderBy(users.role, users.name).all();
	const links = database
		.select({ userId: userIdentities.userId, providerName: identityProviders.name })
		.from(userIdentities)
		.innerJoin(identityProviders, eq(identityProviders.id, userIdentities.providerId))
		.all();
	return rows.map((row) => toUserView(row, links));
}

function toUserView(row: UserRow, links: { userId: string; providerName: string }[]): UserView {
	return {
		id: row.id,
		name: row.name,
		email: row.email,
		role: row.role,
		status:
			row.disabledAt !== null
				? { kind: 'disabled', disabledIso: row.disabledAt.toISOString() }
				: row.pausedAt !== null
					? {
							kind: 'paused',
							pausedIso: row.pausedAt.toISOString(),
							reason: row.pausedReason ?? ''
						}
					: { kind: 'active' },
		hasPassword: row.passwordHash !== null,
		providerNames: links.filter((link) => link.userId === row.id).map((link) => link.providerName),
		lastSignIn:
			row.lastSignInAt === null
				? { kind: 'never' }
				: { kind: 'at', iso: row.lastSignInAt.toISOString() },
		createdIso: row.createdAt.toISOString()
	};
}

/** One user as the Users page shows them. */
export function userView(database: Queryable, id: string): UserView {
	const row = findUserById(database, id);
	if (row === undefined) {
		throw new Error(`No user ${id}`);
	}
	const links = database
		.select({ userId: userIdentities.userId, providerName: identityProviders.name })
		.from(userIdentities)
		.innerJoin(identityProviders, eq(identityProviders.id, userIdentities.providerId))
		.where(eq(userIdentities.userId, id))
		.all();
	return toUserView(row, links);
}

/** Admins who are not disabled or paused, by id: who may sign in to local pages today (SPEC-AGENT-LOCAL 7). */
export function enabledAdmins(database: Queryable): { id: string; name: string }[] {
	return database
		.select({ id: users.id, name: users.name })
		.from(users)
		.where(and(eq(users.role, 'admin'), isNull(users.disabledAt), isNull(users.pausedAt)))
		.orderBy(users.id)
		.all();
}

/** The providers someone has signed in with, by name (none for a password-only account). */
export function providerNamesOf(database: Queryable, userId: string): string[] {
	return database
		.select({ providerName: identityProviders.name })
		.from(userIdentities)
		.innerJoin(identityProviders, eq(identityProviders.id, userIdentities.providerId))
		.where(eq(userIdentities.userId, userId))
		.all()
		.map((row) => row.providerName);
}

/** Names by id: actors on the Activity page, note authors on a machine. */
export function userNames(database: Queryable, ids: string[]): Map<string, string> {
	if (ids.length === 0) {
		return new Map();
	}
	const rows = database
		.select({ id: users.id, name: users.name })
		.from(users)
		.where(inArray(users.id, ids))
		.all();
	return new Map(rows.map((row) => [row.id, row.name]));
}

export type UserChange =
	| { kind: 'done'; user: UserView }
	| { kind: 'refused'; status: 403 | 404 | 409 | 429; message: string };

/** An admin adds (invites) someone. With no password they sign in through a provider. */
export function addUser(
	database: Queryable,
	by: ChangedBy,
	input: { name: string; email: string; role: ConsoleRole; passwordHash: string | null },
	now: number
): UserChange {
	return database.transaction((transaction) => {
		if (findUserByEmail(transaction, input.email) !== undefined) {
			return {
				kind: 'refused',
				status: 409,
				message: 'Someone with that email is already a user.'
			};
		}
		const row = insertUser(transaction, input, now);
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: by.userId },
				kind: 'user-added',
				target: row.email,
				machineId: null,
				detail: { role: row.role, password: input.passwordHash === null ? 'none' : 'set' }
			},
			now
		);
		if (row.role === 'admin') {
			alertAdmins(
				transaction,
				{ kind: 'admin-added', person: row.name },
				{ kind: 'user', ...by },
				now
			);
		}
		return { kind: 'done', user: userView(transaction, row.id) };
	});
}

/** Active admins other than `exceptUserId`: the last-admin protection (S12). */
export function otherActiveAdmins(database: Queryable, exceptUserId: string): number {
	const row = database
		.select({ total: count() })
		.from(users)
		.where(
			and(
				eq(users.role, 'admin'),
				isNull(users.disabledAt),
				isNull(users.pausedAt),
				ne(users.id, exceptUserId)
			)
		)
		.get();
	return row?.total ?? 0;
}

/**
 * An admin changes someone's name and email (S12). The email of someone
 * linked to a provider is the provider's to change, so it is refused here.
 */
export function setDetails(
	database: AppDatabase,
	by: ChangedBy,
	userId: string,
	details: { name: string; email: string },
	now: number
): UserChange {
	return database.transaction((transaction) => {
		const row = findUserById(transaction, userId);
		if (row === undefined) {
			return { kind: 'refused', status: 404, message: 'No user with this id.' };
		}
		const email = details.email.toLowerCase();
		if (email !== row.email) {
			const linked = transaction
				.select({ id: userIdentities.id })
				.from(userIdentities)
				.where(eq(userIdentities.userId, userId))
				.get();
			if (linked !== undefined) {
				return {
					kind: 'refused',
					status: 409,
					message: 'This person signs in through a provider, which keeps their email.'
				};
			}
			const taken = findUserByEmail(transaction, email);
			if (taken !== undefined) {
				return {
					kind: 'refused',
					status: 409,
					message: 'Someone with that email is already a user.'
				};
			}
		}
		if (email === row.email && details.name === row.name) {
			return { kind: 'done', user: userView(transaction, userId) };
		}
		transaction.update(users).set({ name: details.name, email }).where(eq(users.id, userId)).run();
		const detail: Record<string, string> = {};
		if (details.name !== row.name) {
			detail['name'] = `${row.name} → ${details.name}`;
		}
		if (email !== row.email) {
			detail['email'] = `${row.email} → ${email}`;
		}
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: by.userId },
				kind: 'user-details-changed',
				target: email,
				machineId: null,
				detail
			},
			now
		);
		if (email !== row.email) {
			alertAdmins(
				transaction,
				{ kind: 'email-changed', person: row.name, from: row.email, to: email },
				{ kind: 'user', ...by },
				now
			);
		}
		return { kind: 'done', user: userView(transaction, userId) };
	});
}

const LAST_ADMIN =
	'This is the last active admin. Make someone else an admin first, so the server is never left without one.';

export function setRole(
	database: AppDatabase,
	by: ChangedBy,
	userId: string,
	role: ConsoleRole,
	now: number
): UserChange {
	return database.transaction((transaction) => {
		const row = findUserById(transaction, userId);
		if (row === undefined) {
			return { kind: 'refused', status: 404, message: 'No user with this id.' };
		}
		if (row.role === role) {
			return { kind: 'done', user: userView(transaction, userId) };
		}
		if (
			row.role === 'admin' &&
			row.disabledAt === null &&
			otherActiveAdmins(transaction, userId) === 0
		) {
			return { kind: 'refused', status: 409, message: LAST_ADMIN };
		}
		transaction.update(users).set({ role }).where(eq(users.id, userId)).run();
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: by.userId },
				kind: 'user-role-changed',
				target: row.email,
				machineId: null,
				detail: { from: row.role, to: role }
			},
			now
		);
		alertAdmins(
			transaction,
			{ kind: 'role-changed', person: row.name, role },
			{ kind: 'user', ...by },
			now
		);
		return { kind: 'done', user: userView(transaction, userId) };
	});
}

/** Disables someone and ends every session they have, at once (S6). */
export function disableUser(
	database: AppDatabase,
	by: ChangedBy,
	userId: string,
	now: number
): UserChange {
	return database.transaction((transaction) => {
		const row = findUserById(transaction, userId);
		if (row === undefined) {
			return { kind: 'refused', status: 404, message: 'No user with this id.' };
		}
		if (row.disabledAt !== null) {
			return { kind: 'done', user: userView(transaction, userId) };
		}
		if (row.role === 'admin' && otherActiveAdmins(transaction, userId) === 0) {
			return { kind: 'refused', status: 409, message: LAST_ADMIN };
		}
		transaction
			.update(users)
			.set({ disabledAt: new Date(now) })
			.where(eq(users.id, userId))
			.run();
		endSessionsForUser(transaction, userId);
		endChallenges(transaction, userId);
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: by.userId },
				kind: 'user-disabled',
				target: row.email,
				machineId: null,
				detail: {}
			},
			now
		);
		// A member's account gives no one control of the server.
		if (row.role === 'admin') {
			alertAdmins(
				transaction,
				{ kind: 'admin-disabled', person: row.name },
				{ kind: 'user', ...by },
				now
			);
		}
		return { kind: 'done', user: userView(transaction, userId) };
	});
}

export function enableUser(
	database: AppDatabase,
	by: ChangedBy,
	userId: string,
	now: number
): UserChange {
	return database.transaction((transaction) => {
		const row = findUserById(transaction, userId);
		if (row === undefined) {
			return { kind: 'refused', status: 404, message: 'No user with this id.' };
		}
		if (row.disabledAt === null) {
			return { kind: 'done', user: userView(transaction, userId) };
		}
		transaction.update(users).set({ disabledAt: null }).where(eq(users.id, userId)).run();
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: by.userId },
				kind: 'user-enabled',
				target: row.email,
				machineId: null,
				detail: {}
			},
			now
		);
		// A member's account gives no one control of the server.
		if (row.role === 'admin') {
			alertAdmins(
				transaction,
				{ kind: 'admin-enabled', person: row.name },
				{ kind: 'user', ...by },
				now
			);
		}
		return { kind: 'done', user: userView(transaction, userId) };
	});
}

/** When this BMuster was set up: when its first user was added, or now while it has none. */
export function setUpAt(database: Queryable): Date {
	const first = database
		.select({ createdAt: users.createdAt })
		.from(users)
		.orderBy(asc(users.createdAt))
		.limit(1)
		.get();
	return first?.createdAt ?? new Date();
}

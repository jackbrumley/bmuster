import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, ne, not, or, type SQL } from 'drizzle-orm';
import { consoleSessions } from '../../database/schema.ts';
import type { Queryable } from '../../database/connection.ts';
import { recordAudit } from '../audit/audit.ts';

/**
 * Console sessions (SPEC-SIGN-IN S5, S6): an opaque random id in a cookie;
 * the database keeps only its SHA-256. A session ends after 12 hours without
 * a request or 30 days after it started, whichever comes first; one the person
 * asked to be kept signed in on (SPEC-PHONE-SESSIONS part B) after 14 days
 * without a request or 90 days. Which it is stays with the session's row.
 */
export const SESSION_COOKIE = 'bmuster_session';

export const SESSION_IDLE_MS = 12 * 60 * 60_000;
export const SESSION_MAX_MS = 30 * 24 * 60 * 60_000;
export const REMEMBERED_IDLE_MS = 14 * 24 * 60 * 60_000;
export const REMEMBERED_MAX_MS = 90 * 24 * 60 * 60_000;

/** `last_seen_at` is written at most this often, not on every request. */
const TOUCH_EVERY_MS = 60_000;

export type SessionCookieOptions = {
	path: '/';
	httpOnly: true;
	secure: true;
	sameSite: 'lax';
	expires: Date;
};

/** HttpOnly, always Secure, SameSite=Lax; the browser drops it at the session's longest limit. */
export function sessionCookieOptions(expiresAt: Date): SessionCookieOptions {
	return { path: '/', httpOnly: true, secure: true, sameSite: 'lax', expires: expiresAt };
}

export type StartedSession = { userId: string; token: string; expiresAt: Date };

export function hashSessionToken(token: string): string {
	return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function startSession(
	database: Queryable,
	userId: string,
	remember: boolean,
	client: { userAgent: string; ip: string },
	now: number
): StartedSession {
	const token = randomBytes(32).toString('base64url');
	const expiresAt = new Date(now + (remember ? REMEMBERED_MAX_MS : SESSION_MAX_MS));
	database
		.insert(consoleSessions)
		.values({
			idHash: hashSessionToken(token),
			userId,
			createdAt: new Date(now),
			lastSeenAt: new Date(now),
			expiresAt,
			userAgent: client.userAgent.slice(0, 300),
			ip: client.ip,
			remembered: remember
		})
		.run();
	return { userId, token, expiresAt };
}

/** The rows that have not run out at `now`, each by its own idle limit (the longest is in `expiresAt`). */
function stillOpen(now: number): SQL | undefined {
	const seenWithin = (remembered: boolean, idleMs: number) =>
		and(
			eq(consoleSessions.remembered, remembered),
			gt(consoleSessions.lastSeenAt, new Date(now - idleMs))
		);
	return and(
		gt(consoleSessions.expiresAt, new Date(now)),
		or(seenWithin(false, SESSION_IDLE_MS), seenWithin(true, REMEMBERED_IDLE_MS))
	);
}

export type FoundSession = { kind: 'none' } | { kind: 'active'; userId: string };

/**
 * Looks up a cookie's session, and ends it if it has run out. `used` is false for what an open page
 * asks by itself: only a person keeps their session going (SPEC-LIVE LV6).
 */
export function findSession(
	database: Queryable,
	token: string,
	used: boolean,
	now: number
): FoundSession {
	const idHash = hashSessionToken(token);
	const row = database
		.select()
		.from(consoleSessions)
		.where(eq(consoleSessions.idHash, idHash))
		.get();
	if (row === undefined) {
		return { kind: 'none' };
	}
	const idleMs = row.remembered ? REMEMBERED_IDLE_MS : SESSION_IDLE_MS;
	const idle = now - row.lastSeenAt.getTime() >= idleMs;
	if (idle || row.expiresAt.getTime() <= now) {
		database.delete(consoleSessions).where(eq(consoleSessions.idHash, idHash)).run();
		return { kind: 'none' };
	}
	if (used && now - row.lastSeenAt.getTime() >= TOUCH_EVERY_MS) {
		database
			.update(consoleSessions)
			.set({ lastSeenAt: new Date(now) })
			.where(eq(consoleSessions.idHash, idHash))
			.run();
	}
	return { kind: 'active', userId: row.userId };
}

export function endSession(database: Queryable, token: string): void {
	database
		.delete(consoleSessions)
		.where(eq(consoleSessions.idHash, hashSessionToken(token)))
		.run();
}

export function endSessionsForUser(database: Queryable, userId: string): void {
	database.delete(consoleSessions).where(eq(consoleSessions.userId, userId)).run();
}

/** Removes every session that has run out. Called at sign-in, so the table stays small. */
export function pruneSessions(database: Queryable, now: number): void {
	const open = stillOpen(now);
	if (open === undefined) {
		throw new Error('The open-session condition is empty; refusing to delete every session.');
	}
	database.delete(consoleSessions).where(not(open)).run();
}

/**
 * Whether the person is still signed in anywhere: what a running remote session needs
 * (SPEC-PHONE-SESSIONS part C).
 */
export function hasOpenSession(database: Queryable, userId: string, now: number): boolean {
	return (
		database
			.select({ idHash: consoleSessions.idHash })
			.from(consoleSessions)
			.where(and(eq(consoleSessions.userId, userId), stillOpen(now)))
			.limit(1)
			.get() !== undefined
	);
}

/** How many sessions a person has open. */
export function sessionCount(database: Queryable, userId: string): number {
	return database
		.select({ idHash: consoleSessions.idHash })
		.from(consoleSessions)
		.where(eq(consoleSessions.userId, userId))
		.all().length;
}

/** The person's sessions other than `token`'s that are still open (not run out or idle). */
function otherOpenSessions(userId: string, token: string, now: number) {
	return and(
		eq(consoleSessions.userId, userId),
		ne(consoleSessions.idHash, hashSessionToken(token)),
		stillOpen(now)
	);
}

/** How many other browsers or devices the person is signed in on (S21). */
export function otherSessionCount(
	database: Queryable,
	userId: string,
	token: string,
	now: number
): number {
	return database
		.select({ idHash: consoleSessions.idHash })
		.from(consoleSessions)
		.where(otherOpenSessions(userId, token, now))
		.all().length;
}

/**
 * "Sign out everywhere else" (S21): every other console session of the person ends; the one
 * holding `token` stays. AI assistant connections are not sessions and are left alone. Returns
 * how many ended; the audit log records it as a sign-out.
 */
export function signOutOtherSessions(
	database: Queryable,
	token: string,
	user: { id: string; email: string },
	now: number
): number {
	const ended = otherSessionCount(database, user.id, token, now);
	database
		.delete(consoleSessions)
		.where(
			and(eq(consoleSessions.userId, user.id), ne(consoleSessions.idHash, hashSessionToken(token)))
		)
		.run();
	recordAudit(
		database,
		{
			actor: { kind: 'user', userId: user.id },
			kind: 'sign-out',
			target: user.email,
			machineId: null,
			detail: { sessions: 'every other session', ended: String(ended) }
		},
		now
	);
	return ended;
}

/** Sign-out (S6): the session row goes, and the audit log says so. */
export function signOut(
	database: Queryable,
	token: string,
	userId: string,
	email: string,
	now: number
): void {
	endSession(database, token);
	recordAudit(
		database,
		{
			actor: { kind: 'user', userId },
			kind: 'sign-out',
			target: email,
			machineId: null,
			detail: {}
		},
		now
	);
}

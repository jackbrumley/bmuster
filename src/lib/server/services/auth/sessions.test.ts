import { describe, expect, it } from 'vitest';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import { changedBy, addTestUser, NOW } from '#tests/helpers/people.ts';
import { consoleSessions } from '../../database/schema.ts';
import { listAudit } from '../audit/audit.ts';
import { disableUser } from '../users/users.ts';
import { authenticateSession } from './current-user.ts';
import {
	findSession,
	hashSessionToken,
	hasOpenSession,
	pruneSessions,
	REMEMBERED_IDLE_MS,
	REMEMBERED_MAX_MS,
	SESSION_COOKIE,
	SESSION_IDLE_MS,
	SESSION_MAX_MS,
	sessionCookieOptions,
	sessionCount,
	otherSessionCount,
	signOutOtherSessions,
	signOut,
	startSession
} from './sessions.ts';

const CLIENT = { ip: '192.0.2.1', userAgent: 'Vitest' };

describe('console sessions (S5)', () => {
	it('is a random 32-byte id; the database keeps only its SHA-256', async () => {
		const database = testDatabase();
		const user = await addTestUser(database, {
			email: 'a@example.com',
			role: 'admin',
			password: null
		});
		const { token, expiresAt } = startSession(database, user.id, false, CLIENT, NOW);
		expect(Buffer.from(token, 'base64url')).toHaveLength(32);
		expect(startSession(database, user.id, false, CLIENT, NOW).token).not.toBe(token);
		const rows = database.select().from(consoleSessions).all();
		expect(rows.map((row) => row.idHash)).toContain(hashSessionToken(token));
		expect(JSON.stringify(rows)).not.toContain(token);
		expect(hashSessionToken(token)).toMatch(/^[0-9a-f]{64}$/);
		expect(expiresAt.getTime()).toBe(NOW + SESSION_MAX_MS);
	});

	it('sits in an HttpOnly, Secure, SameSite=Lax cookie', () => {
		expect(SESSION_COOKIE).toBe('bmuster_session');
		const expires = new Date(NOW + SESSION_MAX_MS);
		expect(sessionCookieOptions(expires)).toEqual({
			path: '/',
			httpOnly: true,
			secure: true,
			sameSite: 'lax',
			expires
		});
	});

	it('ends after 12 hours idle', async () => {
		const database = testDatabase();
		const user = await addTestUser(database, {
			email: 'a@example.com',
			role: 'admin',
			password: null
		});
		const { token } = startSession(database, user.id, false, CLIENT, NOW);
		const nearlyIdle = NOW + SESSION_IDLE_MS - 1;
		expect(findSession(database, token, true, nearlyIdle).kind).toBe('active');
		// That request counted: another 12 hours from it.
		const later = nearlyIdle + SESSION_IDLE_MS - 1;
		expect(findSession(database, token, true, later).kind).toBe('active');
		expect(findSession(database, token, true, later + SESSION_IDLE_MS).kind).toBe('none');
		expect(sessionCount(database, user.id)).toBe(0);
	});

	it('ends 30 days after it started, however busy', async () => {
		const database = testDatabase();
		const user = await addTestUser(database, {
			email: 'a@example.com',
			role: 'admin',
			password: null
		});
		const { token } = startSession(database, user.id, false, CLIENT, NOW);
		for (let at = NOW; at < NOW + SESSION_MAX_MS; at += SESSION_IDLE_MS / 2) {
			expect(findSession(database, token, true, at).kind).toBe('active');
		}
		expect(findSession(database, token, true, NOW + SESSION_MAX_MS).kind).toBe('none');
	});
});

describe('keep me signed in (SPEC-PHONE-SESSIONS part B)', () => {
	const DAY = 24 * 60 * 60_000;

	async function person() {
		const database = testDatabase();
		const user = await addTestUser(database, {
			email: 'a@example.com',
			role: 'admin',
			password: null
		});
		return { database, user };
	}

	it('PS6: a remembered session ends after 14 days idle, an ordinary one after 12 hours', async () => {
		const { database, user } = await person();
		const kept = startSession(database, user.id, true, CLIENT, NOW);
		const ordinary = startSession(database, user.id, false, CLIENT, NOW);
		expect(findSession(database, ordinary.token, true, NOW + DAY / 2).kind).toBe('none');
		expect(findSession(database, kept.token, true, NOW + 14 * DAY - 1).kind).toBe('active');
		// That request counted: another 14 days from it.
		expect(findSession(database, kept.token, true, NOW + 28 * DAY - 1).kind).toBe('none');
		expect(sessionCount(database, user.id)).toBe(0);
	});

	it('PS6: a remembered session ends 90 days after it started, an ordinary one after 30', async () => {
		const { database, user } = await person();
		const kept = startSession(database, user.id, true, CLIENT, NOW);
		const ordinary = startSession(database, user.id, false, CLIENT, NOW);
		expect(kept.expiresAt.getTime()).toBe(NOW + 90 * DAY);
		expect(ordinary.expiresAt.getTime()).toBe(NOW + 30 * DAY);
		for (let at = NOW; at < NOW + 90 * DAY; at += 7 * DAY) {
			expect(findSession(database, kept.token, true, at).kind).toBe('active');
		}
		expect(findSession(database, kept.token, true, NOW + 90 * DAY).kind).toBe('none');
	});

	it('PS6: pruning, counting and the open check use each session’s own limit', async () => {
		const { database, user } = await person();
		const here = startSession(database, user.id, false, CLIENT, NOW + DAY);
		const kept = startSession(database, user.id, true, CLIENT, NOW);
		const ordinary = startSession(database, user.id, false, CLIENT, NOW);
		expect(otherSessionCount(database, user.id, here.token, NOW + DAY)).toBe(1);
		pruneSessions(database, NOW + DAY);
		expect(sessionCount(database, user.id)).toBe(2);
		expect(findSession(database, ordinary.token, true, NOW + DAY).kind).toBe('none');
		signOut(database, here.token, user.id, user.email, NOW + DAY);
		expect(hasOpenSession(database, user.id, NOW + REMEMBERED_IDLE_MS - 1)).toBe(true);
		expect(hasOpenSession(database, user.id, NOW + REMEMBERED_IDLE_MS)).toBe(false);
		pruneSessions(database, NOW + REMEMBERED_MAX_MS);
		expect(findSession(database, kept.token, true, NOW).kind).toBe('none');
	});
});

describe('signing out everywhere else (S21)', () => {
	it("S21: ends the person's other sessions, keeps this one and other people's, and is audited", async () => {
		const database = testDatabase();
		const ada = await addTestUser(database, {
			email: 'ada@example.com',
			role: 'admin',
			password: null
		});
		const kim = await addTestUser(database, {
			email: 'kim@example.com',
			role: 'member',
			password: null
		});
		const here = startSession(database, ada.id, false, CLIENT, NOW);
		const phone = startSession(database, ada.id, false, CLIENT, NOW);
		const laptop = startSession(database, ada.id, false, CLIENT, NOW);
		const kims = startSession(database, kim.id, false, CLIENT, NOW);

		expect(otherSessionCount(database, ada.id, here.token, NOW)).toBe(2);
		expect(signOutOtherSessions(database, here.token, ada, NOW)).toBe(2);

		expect(findSession(database, here.token, true, NOW).kind).toBe('active');
		expect(findSession(database, phone.token, true, NOW).kind).toBe('none');
		expect(findSession(database, laptop.token, true, NOW).kind).toBe('none');
		expect(findSession(database, kims.token, true, NOW).kind).toBe('active');
		expect(otherSessionCount(database, ada.id, here.token, NOW)).toBe(0);
		expect(listAudit(database, 1)[0]).toMatchObject({
			kind: 'sign-out',
			actorUserId: ada.id,
			target: 'ada@example.com',
			detail: { sessions: 'every other session', ended: '2' }
		});
	});

	it('S21: counts only the other sessions still open', async () => {
		const database = testDatabase();
		const ada = await addTestUser(database, {
			email: 'ada@example.com',
			role: 'admin',
			password: null
		});
		const here = startSession(database, ada.id, false, CLIENT, NOW);
		startSession(database, ada.id, false, CLIENT, NOW - SESSION_IDLE_MS - 1);
		startSession(database, ada.id, false, CLIENT, NOW - 60_000);
		expect(otherSessionCount(database, ada.id, here.token, NOW)).toBe(1);
	});
});

describe('ending sessions (S6)', () => {
	it('sign-out ends that session only', async () => {
		const database = testDatabase();
		const user = await addTestUser(database, {
			email: 'a@example.com',
			role: 'admin',
			password: null
		});
		const first = startSession(database, user.id, false, CLIENT, NOW);
		const second = startSession(database, user.id, false, CLIENT, NOW);
		signOut(database, first.token, user.id, user.email, NOW);
		expect(findSession(database, first.token, true, NOW).kind).toBe('none');
		expect(findSession(database, second.token, true, NOW).kind).toBe('active');
	});

	it('disabling someone ends all their sessions at once', async () => {
		const database = testDatabase();
		const admin = await addTestUser(database, {
			email: 'admin@example.com',
			role: 'admin',
			password: null
		});
		const member = await addTestUser(database, {
			email: 'm@example.com',
			role: 'member',
			password: null
		});
		const tokens = [1, 2, 3].map(() => startSession(database, member.id, false, CLIENT, NOW).token);
		expect(disableUser(database, changedBy(admin.id), member.id, NOW).kind).toBe('done');
		expect(sessionCount(database, member.id)).toBe(0);
		for (const token of tokens) {
			expect(authenticateSession(database, token, NOW)).toBeUndefined();
		}
	});
});

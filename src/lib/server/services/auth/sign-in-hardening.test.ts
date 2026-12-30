import { describe, expect, it } from 'vitest';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import { addTestUser, changedBy, CLIENT, NOW, PASSWORD } from '#tests/helpers/people.ts';
import { listAudit } from '../audit/audit.ts';
import { setPassword } from '../users/member-password.ts';
import { disableUser } from '../users/users.ts';
import { signInWithPassword, WRONG_DETAILS } from './password-sign-in.ts';
import { findChallenge, startChallenge } from './sign-in-challenges.ts';
import { ADDRESS_LIMIT, EMAIL_LIMIT, PAUSED } from './sign-in-limits.ts';

/** What the security sweep closed in signing in (SPEC-ADMIN-SAFETY part 14). */

const NEW_PASSWORD = 'a brand new password';

async function setUp() {
	const database = testDatabase();
	const admin = await addTestUser(database, {
		email: 'admin@example.com',
		role: 'admin',
		password: PASSWORD
	});
	const kim = await addTestUser(database, {
		email: 'kim@example.com',
		role: 'member',
		password: PASSWORD
	});
	const signIn = (email: string, password: string, ip: string, now: number) =>
		signInWithPassword(
			database,
			{ email, password, remember: false },
			{ ip, userAgent: 'Vitest' },
			now
		);
	return { database, admin, kim, signIn };
}

describe('AS19: signing in while something changes', () => {
	it('AS19: a sign-in waiting for its code ends with a new password, or a disabled account', async () => {
		const { database, admin, kim } = await setUp();
		const waiting = () =>
			startChallenge(database, kim.id, 'code', { method: 'password', remember: false }, CLIENT, NOW)
				.token;
		const before = waiting();
		expect(findChallenge(database, before, 'code', NOW).kind).toBe('active');
		await setPassword(database, changedBy(admin.id), kim.id, NEW_PASSWORD, NOW);
		expect(findChallenge(database, before, 'code', NOW).kind).not.toBe('active');
		const again = waiting();
		disableUser(database, changedBy(admin.id), kim.id, NOW);
		expect(findChallenge(database, again, 'code', NOW).kind).not.toBe('active');
	});

	it('AS19: a password changed while it is being checked does not let the old one in', async () => {
		const { database, admin, kim, signIn } = await setUp();
		const slow = signIn(kim.email, PASSWORD, CLIENT.ip, NOW);
		await setPassword(database, changedBy(admin.id), kim.id, NEW_PASSWORD, NOW);
		// Both checks run side by side, so either may finish first; the old password never wins late.
		const result = await slow;
		if (result.kind === 'refused') {
			expect(result.message).toBe(WRONG_DETAILS);
		}
		expect((await signIn(kim.email, PASSWORD, CLIENT.ip, NOW)).kind).toBe('refused');
	});

	it('AS19: an account disabled while the password is being checked stays out', async () => {
		const { database, admin, kim, signIn } = await setUp();
		const slow = signIn(kim.email, PASSWORD, CLIENT.ip, NOW);
		disableUser(database, changedBy(admin.id), kim.id, NOW);
		expect(await slow).toEqual({ kind: 'refused', message: WRONG_DETAILS });
	});
});

describe('AS19: a pause is one line in Activity', () => {
	const pauses = (database: ReturnType<typeof testDatabase>, reason: string) =>
		listAudit(database, 500).filter((entry) => entry.detail['reason'] === reason).length;

	it('AS19: for an email, once each pause however often it is tried', async () => {
		const { database, kim, signIn } = await setUp();
		const wrongUntilPaused = async (from: number) => {
			for (let at = 0; at < EMAIL_LIMIT.failures; at += 1) {
				await signIn(kim.email, 'wrong wrong wrong', CLIENT.ip, from + at);
			}
			for (let at = 0; at < 5; at += 1) {
				expect(await signIn(kim.email, PASSWORD, CLIENT.ip, from + 10 + at)).toEqual({
					kind: 'refused',
					message: PAUSED
				});
			}
		};
		await wrongUntilPaused(NOW);
		expect(pauses(database, 'paused-email')).toBe(1);
	});

	it('AS19: for an address, once, and once more for another address', async () => {
		const { database, signIn } = await setUp();
		for (const ip of ['198.51.100.1', '198.51.100.2']) {
			for (let at = 0; at < ADDRESS_LIMIT.failures + 5; at += 1) {
				await signIn(`nobody-${String(at)}@example.com`, 'wrong wrong wrong', ip, NOW + at);
			}
		}
		expect(pauses(database, 'paused-address')).toBe(2);
	});
});

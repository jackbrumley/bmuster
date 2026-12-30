import { describe, expect, it } from 'vitest';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import { changedBy, addTestUser, CLIENT, NOW, PASSWORD } from '#tests/helpers/people.ts';
import { userIdentities } from '../../database/schema.ts';
import { addProvider } from '../auth/identity-providers.ts';
import { listAudit } from '../audit/audit.ts';
import type { CurrentPassword } from '#lib/domain/auth/sign-in-check.ts';
import { setOwnPassword } from '../auth/own-password.ts';
import { createPasswordLink, findUsableLink } from '../auth/password-links.ts';
import { hashPassword } from '../auth/passwords.ts';
import { signInWithPassword } from '../auth/password-sign-in.ts';
import { findSession, sessionCount, startSession } from '../auth/sessions.ts';
import {
	addUser,
	disableUser,
	enableUser,
	findUserById,
	listUsers,
	setDetails,
	setPasswordHash,
	setRole
} from './users.ts';
import { setPassword } from './member-password.ts';

describe('users (S12)', () => {
	it('adds (invites) someone, with or without a password, once per email', async () => {
		const database = testDatabase();
		const admin = await addTestUser(database, {
			email: 'admin@example.com',
			role: 'admin',
			password: PASSWORD
		});
		const invited = addUser(
			database,
			changedBy(admin.id),
			{ name: 'Priya', email: 'Priya@Example.com', role: 'member', passwordHash: null },
			NOW
		);
		expect(invited).toMatchObject({
			kind: 'done',
			user: { email: 'priya@example.com', hasPassword: false, role: 'member' }
		});
		const withPassword = addUser(
			database,
			changedBy(admin.id),
			{
				name: 'Tom',
				email: 'tom@example.com',
				role: 'admin',
				passwordHash: await hashPassword(PASSWORD)
			},
			NOW
		);
		expect(withPassword).toMatchObject({
			kind: 'done',
			user: { hasPassword: true, role: 'admin' }
		});
		expect(
			addUser(
				database,
				changedBy(admin.id),
				{ name: 'P2', email: 'priya@example.com', role: 'member', passwordHash: null },
				NOW
			)
		).toMatchObject({
			kind: 'refused',
			status: 409
		});
		expect(listUsers(database)).toHaveLength(3);
	});

	it('edits name and email, but not the email a provider keeps', async () => {
		const database = testDatabase();
		const admin = await addTestUser(database, {
			email: 'admin@example.com',
			role: 'admin',
			password: PASSWORD
		});
		const member = await addTestUser(database, {
			email: 'sam@example.com',
			role: 'member',
			password: PASSWORD
		});
		expect(
			setDetails(
				database,
				changedBy(admin.id),
				member.id,
				{ name: 'Sam Lee', email: 'Sam.Lee@example.com' },
				NOW
			)
		).toMatchObject({
			kind: 'done',
			user: { name: 'Sam Lee', email: 'sam.lee@example.com' }
		});
		expect(
			setDetails(
				database,
				changedBy(admin.id),
				member.id,
				{ name: 'Sam', email: 'admin@example.com' },
				NOW
			)
		).toMatchObject({ kind: 'refused', status: 409 });

		const provider = addProvider(
			database,
			changedBy(admin.id),
			{
				name: 'Authentik',
				kind: 'authentik',
				issuer: 'https://auth.example/application/o/b/',
				clientId: 'c',
				clientSecret: 's',
				scopes: ['openid'],
				newPeople: 'invited',
				enabled: true
			},
			Buffer.alloc(32, 2),
			NOW
		);
		database
			.insert(userIdentities)
			.values({
				id: crypto.randomUUID(),
				userId: member.id,
				providerId: provider.id,
				subject: 'sub-1'
			})
			.run();
		expect(
			setDetails(
				database,
				changedBy(admin.id),
				member.id,
				{ name: 'Sam', email: 'sam@other.example' },
				NOW
			)
		).toMatchObject({ kind: 'refused', status: 409 });
		expect(
			setDetails(
				database,
				changedBy(admin.id),
				member.id,
				{ name: 'Samuel', email: 'sam.lee@example.com' },
				NOW
			)
		).toMatchObject({
			kind: 'done',
			user: { name: 'Samuel', providerNames: ['Authentik'] }
		});
	});

	it('changes roles, disables and enables', async () => {
		const database = testDatabase();
		const admin = await addTestUser(database, {
			email: 'admin@example.com',
			role: 'admin',
			password: PASSWORD
		});
		const member = await addTestUser(database, {
			email: 'm@example.com',
			role: 'member',
			password: null
		});
		expect(setRole(database, changedBy(admin.id), member.id, 'admin', NOW)).toMatchObject({
			kind: 'done',
			user: { role: 'admin' }
		});
		expect(disableUser(database, changedBy(admin.id), member.id, NOW)).toMatchObject({
			kind: 'done',
			user: { status: { kind: 'disabled' } }
		});
		expect(enableUser(database, changedBy(admin.id), member.id, NOW)).toMatchObject({
			kind: 'done',
			user: { status: { kind: 'active' } }
		});
	});

	it('never disables or demotes the last active admin', async () => {
		const database = testDatabase();
		const admin = await addTestUser(database, {
			email: 'admin@example.com',
			role: 'admin',
			password: PASSWORD
		});
		const other = await addTestUser(database, {
			email: 'other@example.com',
			role: 'admin',
			password: PASSWORD
		});
		expect(disableUser(database, changedBy(admin.id), other.id, NOW).kind).toBe('done');
		// `other` is disabled, so `admin` is the last active admin.
		expect(setRole(database, changedBy(admin.id), admin.id, 'member', NOW)).toMatchObject({
			kind: 'refused',
			status: 409
		});
		expect(disableUser(database, changedBy(admin.id), admin.id, NOW)).toMatchObject({
			kind: 'refused',
			status: 409
		});
		expect(enableUser(database, changedBy(admin.id), other.id, NOW).kind).toBe('done');
		expect(setRole(database, changedBy(admin.id), admin.id, 'member', NOW).kind).toBe('done');
	});

	it("resets a member's password and ends their sessions; another admin's is refused", async () => {
		const database = testDatabase();
		const admin = await addTestUser(database, {
			email: 'admin@example.com',
			role: 'admin',
			password: PASSWORD
		});
		const other = await addTestUser(database, {
			email: 'other@example.com',
			role: 'admin',
			password: PASSWORD
		});
		const member = await addTestUser(database, {
			email: 'm@example.com',
			role: 'member',
			password: null
		});
		startSession(database, member.id, false, CLIENT, NOW);
		expect(
			await setPassword(database, changedBy(admin.id), member.id, 'a brand new password', NOW)
		).toMatchObject({ kind: 'done', user: { hasPassword: true } });
		expect(sessionCount(database, member.id)).toBe(0);
		expect(
			await setPassword(database, changedBy(admin.id), other.id, 'a brand new password', NOW)
		).toMatchObject({ kind: 'refused', status: 409 });
		// Their own has its own action, which checks the current one (PS19).
		expect(
			await setPassword(database, changedBy(admin.id), admin.id, 'my own new password', NOW)
		).toMatchObject({ kind: 'refused', status: 409 });
	});
});

describe('changing your own password (SPEC-PHONE-SESSIONS part G)', () => {
	const NEW = 'a brand new password';
	const MINUTE = 60_000;

	async function setUpOwn(password: string | null) {
		const database = testDatabase();
		const ada = await addTestUser(database, { email: 'ada@example.com', role: 'admin', password });
		const here = startSession(database, ada.id, false, CLIENT, NOW).token;
		const elsewhere = startSession(database, ada.id, true, CLIENT, NOW).token;
		const change = (current: CurrentPassword, now = NOW) =>
			setOwnPassword(
				database,
				{ token: here, userId: ada.id, current, password: NEW, ip: CLIENT.ip },
				now
			);
		const signsInWith = async (typed: string, now = NOW) =>
			(
				await signInWithPassword(
					database,
					{ email: ada.email, password: typed, remember: false },
					{ ...CLIENT, ip: '198.51.100.9' },
					now
				)
			).kind;
		return { database, ada, here, elsewhere, change, signsInWith };
	}
	const given = (password: string): CurrentPassword => ({ kind: 'password', password });

	it('PS19: with the current one it changes, ends every other console session and keeps this one', async () => {
		const { database, ada, here, elsewhere, change, signsInWith } = await setUpOwn(PASSWORD);
		expect((await change(given(PASSWORD))).kind).toBe('done');
		expect(findSession(database, here, true, NOW).kind).toBe('active');
		expect(findSession(database, elsewhere, true, NOW).kind).toBe('none');
		expect(await signsInWith(PASSWORD)).toBe('refused');
		expect(await signsInWith(NEW)).not.toBe('refused');
		expect(
			listAudit(database, 20).find((entry) => entry.kind === 'user-password-set')
		).toMatchObject({ actorUserId: ada.id, target: ada.email });
	});

	it('PS19: wrong or missing, nothing changes, and wrong answers count towards the pauses', async () => {
		const { database, elsewhere, change } = await setUpOwn(PASSWORD);
		// Recently signed in, which is not enough while there is a password.
		expect(await change({ kind: 'none-set' })).toMatchObject({ kind: 'refused', status: 403 });
		for (let attempt = 0; attempt < 5; attempt += 1) {
			expect(await change(given('wrong password'))).toMatchObject({ status: 403 });
		}
		expect(await change(given(PASSWORD))).toMatchObject({ kind: 'refused', status: 429 });
		expect(findSession(database, elsewhere, true, NOW).kind).toBe('active');
		expect(listAudit(database, 20).some((entry) => entry.kind === 'user-password-set')).toBe(false);
	});

	it('PS19: with none set, only within 10 minutes of signing in', async () => {
		const late = await setUpOwn(null);
		expect(await late.change({ kind: 'none-set' }, NOW + 10 * MINUTE + 1)).toMatchObject({
			kind: 'refused',
			status: 403
		});
		expect(findUserById(late.database, late.ada.id)?.passwordHash).toBeNull();

		const soon = await setUpOwn(null);
		expect((await soon.change({ kind: 'none-set' }, NOW + 10 * MINUTE)).kind).toBe('done');
		expect(findSession(soon.database, soon.elsewhere, true, NOW + 10 * MINUTE).kind).toBe('none');
	});

	it('PS19: a change made while the current one was being checked wins', async () => {
		const { database, ada, change } = await setUpOwn(PASSWORD);
		const changing = change(given(PASSWORD));
		setPasswordHash(database, ada.id, 'reset from the command line');
		expect(await changing).toMatchObject({ kind: 'refused', status: 409 });
		expect(findUserById(database, ada.id)?.passwordHash).toBe('reset from the command line');
	});

	it('PS19: a reset link sent earlier stops working', async () => {
		const { database, ada, change } = await setUpOwn(PASSWORD);
		const { token } = createPasswordLink(database, ada.id, 'reset', NOW);
		await change(given(PASSWORD));
		expect(findUsableLink(database, token, 'reset', NOW).kind).toBe('unusable');
	});
});

import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { SECRETS_KEY } from '#tests/helpers/email.ts';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import { addTestUser, changedBy, CLIENT, NOW, PASSWORD } from '#tests/helpers/people.ts';
import { codeFor, turnOnTwoFactor } from '#tests/helpers/two-factor.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { identityProviders, userIdentities } from '../../database/schema.ts';
import { listAudit } from '../audit/audit.ts';
import { updateSettingAsSystem } from '../settings/settings.ts';
import { inviteUser } from '../users/invitations.ts';
import { findUserById, markSignedIn, toConsoleUser } from '../users/users.ts';
import { addProvider } from './identity-providers.ts';
import { turnOnOwnTwoFactor } from './own-two-factor.ts';
import { signInWithPassword } from './password-sign-in.ts';
import { useProviderOnly } from './provider-only.ts';
import { reconfirmSignIn } from './recent-sign-in.ts';
import { findSession, startSession } from './sessions.ts';
import { isTwoFactorOn, startTotpSetUp, turnOffTwoFactor, twoFactorStatus } from './two-factor.ts';

async function setUp() {
	const database = testDatabase();
	const person = (email: string, role: 'admin' | 'member', password: string | null) =>
		addTestUser(database, { email, role, password });
	const admin = await person('admin@example.com', 'admin', PASSWORD);
	const member = await person('bea@example.com', 'member', PASSWORD);
	const provider = addProvider(
		database,
		changedBy(admin.id),
		{
			name: 'Microsoft 365',
			kind: 'microsoft-entra',
			issuer: 'https://login.example.test/tenant/v2.0',
			clientId: 'client',
			clientSecret: 'secret',
			scopes: ['openid'],
			newPeople: 'invited',
			enabled: true
		},
		SECRETS_KEY,
		NOW
	);
	const { token } = startSession(database, admin.id, false, CLIENT, NOW);
	const link = (userId: string) => {
		database
			.insert(userIdentities)
			.values({ id: userId, userId, providerId: provider.id, subject: userId })
			.run();
		markSignedIn(database, userId, NOW);
	};
	const drop = (userId: string) =>
		useProviderOnly(database, { ...changedBy(admin.id), token }, userId, NOW);
	return { database, admin, member, provider, token, link, drop, person };
}

const passwordOf = (database: AppDatabase, id: string) =>
	findUserById(database, id)?.passwordHash ?? null;

describe('signing in through a provider only (SPEC-ADMIN-SAFETY part 12)', () => {
	it('AS17: takes a member’s password, two-factor and sessions, and says so in Activity', async () => {
		const { database, member, link, drop } = await setUp();
		link(member.id);
		await turnOnTwoFactor(database, member, NOW);
		const session = startSession(database, member.id, false, CLIENT, NOW);
		expect(drop(member.id)).toMatchObject({ kind: 'done', user: { hasPassword: false } });
		expect(isTwoFactorOn(database, member.id)).toBe(false);
		expect(findSession(database, session.token, true, NOW).kind).toBe('none');
		expect(listAudit(database, 1)[0]).toMatchObject({
			kind: 'user-details-changed',
			target: 'bea@example.com',
			detail: {
				'sign-in': 'password removed, provider only',
				'two-factor': 'removed with the password'
			}
		});
		const attempt = { email: 'bea@example.com', password: PASSWORD, remember: false };
		expect((await signInWithPassword(database, attempt, CLIENT, NOW)).kind).toBe('refused');
	});

	it('AS17: keeps two-factor while the server also asks after a provider', async () => {
		const { database, member, link, drop } = await setUp();
		link(member.id);
		await turnOnTwoFactor(database, member, NOW);
		updateSettingAsSystem(database, 'providerTwoFactor', true, 'test', NOW);
		expect(drop(member.id).kind).toBe('done');
		expect(isTwoFactorOn(database, member.id)).toBe(true);
	});

	it('AS17: never takes someone’s only way in', async () => {
		const { database, member, provider, link, drop } = await setUp();
		// In use and not linked: BMuster never links an account in use by its email.
		markSignedIn(database, member.id, NOW);
		expect(drop(member.id)).toMatchObject({ kind: 'refused', status: 409 });
		link(member.id);
		database
			.update(identityProviders)
			.set({ enabled: false })
			.where(eq(identityProviders.id, provider.id))
			.run();
		expect(drop(member.id)).toMatchObject({ kind: 'refused', status: 409 });
		expect(passwordOf(database, member.id)).not.toBeNull();
	});

	it('AS17: someone who never signed in may use any provider that is on', async () => {
		const { database, member, provider, drop } = await setUp();
		database
			.update(identityProviders)
			.set({ enabled: false })
			.where(eq(identityProviders.id, provider.id))
			.run();
		expect(drop(member.id)).toMatchObject({ kind: 'refused' });
		database.update(identityProviders).set({ enabled: true }).run();
		expect(drop(member.id)).toMatchObject({ kind: 'done' });
	});

	it('AS17: an admin’s is only their own to take, and this session stays', async () => {
		const { database, admin, token, link, drop, person } = await setUp();
		const other = await person('other@example.com', 'admin', PASSWORD);
		link(other.id);
		expect(drop(other.id)).toMatchObject({ kind: 'refused', status: 409 });
		expect(passwordOf(database, other.id)).not.toBeNull();
		link(admin.id);
		const elsewhere = startSession(database, admin.id, false, CLIENT, NOW);
		expect(drop(admin.id).kind).toBe('done');
		expect(findSession(database, token, true, NOW).kind).toBe('active');
		expect(findSession(database, elsewhere.token, true, NOW).kind).toBe('none');
	});

	it('AS17: an admin in use gets no invitation, whose link would hand over the account', async () => {
		const { database, admin, link, person } = await setUp();
		const other = await person('other@example.com', 'admin', null);
		link(other.id);
		const context = { secretsKey: SECRETS_KEY, adminOrigin: 'https://bm.example.com' };
		expect(inviteUser(database, toConsoleUser(admin), other.id, context, NOW)).toMatchObject({
			kind: 'refused',
			status: 409
		});
	});
});

describe('two-factor with no password (SPEC-ADMIN-SAFETY part 13)', () => {
	async function providerPerson(settingOn: boolean) {
		const all = await setUp();
		const user = await all.person('cy@example.com', 'member', null);
		all.link(user.id);
		updateSettingAsSystem(all.database, 'providerTwoFactor', settingOn, 'test', NOW);
		const { token } = startSession(all.database, user.id, false, CLIENT, NOW);
		return { ...all, user, token };
	}
	const none = { kind: 'none-set' } as const;

	it('AS18: is not offered while the provider alone decides', async () => {
		const { database, user } = await providerPerson(false);
		expect(twoFactorStatus(database, user).kind).toBe('no-password');
		expect(startTotpSetUp(database, SECRETS_KEY, user, NOW).kind).toBe('refused');
	});

	it('AS18: is set up only within 10 minutes of signing in, then answers checks and turns off', async () => {
		const { database, user, token } = await providerPerson(true);
		const on = (at: number) => {
			expect(startTotpSetUp(database, SECRETS_KEY, user, at).kind).toBe('started');
			const code = codeFor(database, user.id, at);
			const input = { token, current: none, code, ip: CLIENT.ip };
			return turnOnOwnTwoFactor(database, SECRETS_KEY, user, input, at);
		};
		expect(await on(NOW + 11 * 60_000)).toMatchObject({ kind: 'refused', status: 403 });
		expect(isTwoFactorOn(database, user.id)).toBe(false);
		expect((await on(NOW + 60_000)).kind).toBe('on');

		const later = NOW + 30 * 60_000;
		const recheck = { kind: 'code', code: codeFor(database, user.id, later) } as const;
		const attempt = { token, userId: user.id, recheck, ip: CLIENT.ip };
		expect((await reconfirmSignIn(database, SECRETS_KEY, attempt, later)).kind).toBe('confirmed');

		const end = later + 60_000;
		const off = (code: string) =>
			turnOffTwoFactor(database, SECRETS_KEY, user, { current: none, code }, CLIENT.ip, end);
		expect((await off('000000')).kind).toBe('refused');
		expect((await off(codeFor(database, user.id, end))).kind).toBe('off');
	});

	it('AS18: someone with a password cannot leave it out', async () => {
		const { database, member } = await setUp();
		const { token } = startSession(database, member.id, false, CLIENT, NOW);
		startTotpSetUp(database, SECRETS_KEY, member, NOW);
		const input = {
			token,
			current: none,
			code: codeFor(database, member.id, NOW),
			ip: CLIENT.ip
		};
		expect((await turnOnOwnTwoFactor(database, SECRETS_KEY, member, input, NOW)).kind).toBe(
			'refused'
		);
		await turnOnTwoFactor(database, member, NOW + 60_000);
		const code = codeFor(database, member.id, NOW + 120_000);
		const off = await turnOffTwoFactor(
			database,
			SECRETS_KEY,
			member,
			{ current: none, code },
			CLIENT.ip,
			NOW + 120_000
		);
		expect(off.kind).toBe('refused');
		expect(isTwoFactorOn(database, member.id)).toBe(true);
	});
});

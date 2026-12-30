import { describe, expect, it } from 'vitest';
import { SECRETS_KEY } from '#tests/helpers/email.ts';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import { changedBy, addTestUser, CLIENT, NOW, PASSWORD } from '#tests/helpers/people.ts';
import { codeFor, turnOnTwoFactor } from '#tests/helpers/two-factor.ts';
import { consoleSessions, signInFailures } from '../../database/schema.ts';
import { updateSettingAsSystem } from '../settings/settings.ts';
import { setPassword } from '../users/member-password.ts';
import { addProvider } from './identity-providers.ts';
import { signInWithPassword, WRONG_DETAILS } from './password-sign-in.ts';
import { findSession } from './sessions.ts';
import { findChallenge } from './sign-in-challenges.ts';
import { ADDRESS_LIMIT, EMAIL_LIMIT, PAUSED } from './sign-in-limits.ts';
import { sessionOrChallenge } from './sign-in-steps.ts';
import { answerCodeStep, answerSetUpStep, setUpStepKey } from './two-factor-sign-in.ts';

const KEY = Buffer.alloc(32, 9);

describe('password sign-in (S3)', () => {
	it('starts a session for the right email and password, in any case', async () => {
		const database = testDatabase();
		const user = await addTestUser(database, {
			email: 'jack@example.com',
			role: 'admin',
			password: PASSWORD
		});
		const result = await signInWithPassword(
			database,
			{ email: ' Jack@Example.com ', password: PASSWORD, remember: false },
			CLIENT,
			NOW
		);
		if (result.kind !== 'signed-in') throw new Error(result.kind);
		expect(result.user.id).toBe(user.id);
		expect(findSession(database, result.session.token, true, NOW)).toEqual({
			kind: 'active',
			userId: user.id
		});
	});

	it('gives one plain message that does not say which part was wrong', async () => {
		const database = testDatabase();
		await addTestUser(database, { email: 'jack@example.com', role: 'admin', password: PASSWORD });
		const wrongPassword = await signInWithPassword(
			database,
			{ email: 'jack@example.com', password: 'not the password', remember: false },
			CLIENT,
			NOW
		);
		const unknownEmail = await signInWithPassword(
			database,
			{ email: 'nobody@example.com', password: PASSWORD, remember: false },
			CLIENT,
			NOW
		);
		expect(wrongPassword).toEqual({ kind: 'refused', message: WRONG_DETAILS });
		expect(unknownEmail).toEqual(wrongPassword);
	});
});

describe('sign-in pauses (S4)', () => {
	it('pauses an email for 5 minutes after 5 failures, from any address', async () => {
		const database = testDatabase();
		await addTestUser(database, { email: 'jack@example.com', role: 'admin', password: PASSWORD });
		for (let attempt = 0; attempt < EMAIL_LIMIT.failures; attempt += 1) {
			const client = { ip: `198.51.100.${attempt}`, userAgent: 'Vitest' };
			await signInWithPassword(
				database,
				{ email: 'jack@example.com', password: 'guess guess guess', remember: false },
				client,
				NOW + attempt
			);
		}
		const lastFailure = NOW + EMAIL_LIMIT.failures - 1;
		const elsewhere = { ip: '203.0.113.7', userAgent: 'Vitest' };
		// Even the right password is refused while paused.
		expect(
			await signInWithPassword(
				database,
				{ email: 'jack@example.com', password: PASSWORD, remember: false },
				elsewhere,
				lastFailure + 1000
			)
		).toEqual({ kind: 'refused', message: PAUSED });
		expect(
			await signInWithPassword(
				database,
				{ email: 'jack@example.com', password: PASSWORD, remember: false },
				elsewhere,
				lastFailure + EMAIL_LIMIT.pauseMs - 1
			)
		).toEqual({ kind: 'refused', message: PAUSED });
		const after = await signInWithPassword(
			database,
			{ email: 'jack@example.com', password: PASSWORD, remember: false },
			elsewhere,
			lastFailure + EMAIL_LIMIT.pauseMs
		);
		expect(after.kind).toBe('signed-in');
	});

	it('pauses an address after 20 failures in 10 minutes, whatever the emails', async () => {
		const database = testDatabase();
		await addTestUser(database, { email: 'jack@example.com', role: 'admin', password: PASSWORD });
		for (let attempt = 0; attempt < ADDRESS_LIMIT.failures; attempt += 1) {
			await signInWithPassword(
				database,
				{ email: `guess${attempt}@example.com`, password: 'guess guess guess', remember: false },
				CLIENT,
				NOW
			);
		}
		expect(
			await signInWithPassword(
				database,
				{ email: 'jack@example.com', password: PASSWORD, remember: false },
				CLIENT,
				NOW + 1
			)
		).toEqual({ kind: 'refused', message: PAUSED });
		const otherAddress = { ip: '203.0.113.9', userAgent: 'Vitest' };
		expect(
			(
				await signInWithPassword(
					database,
					{ email: 'jack@example.com', password: PASSWORD, remember: false },
					otherAddress,
					NOW + 1
				)
			).kind
		).toBe('signed-in');
		expect(
			(
				await signInWithPassword(
					database,
					{ email: 'jack@example.com', password: PASSWORD, remember: false },
					CLIENT,
					NOW + ADDRESS_LIMIT.windowMs
				)
			).kind
		).toBe('signed-in');
	});
});

describe('passwords next to providers (S11)', () => {
	it('lets an admin sign in with a password while providers are on', async () => {
		const database = testDatabase();
		const admin = await addTestUser(database, {
			email: 'jack@example.com',
			role: 'admin',
			password: PASSWORD
		});
		addProvider(
			database,
			changedBy(admin.id),
			{
				name: 'Microsoft 365',
				kind: 'microsoft-entra',
				issuer: 'https://login.microsoftonline.com/tenant/v2.0',
				clientId: 'client',
				clientSecret: 'secret',
				scopes: ['openid', 'email'],
				newPeople: 'invited',
				enabled: true
			},
			KEY,
			NOW
		);
		expect(
			(
				await signInWithPassword(
					database,
					{ email: 'jack@example.com', password: PASSWORD, remember: false },
					CLIENT,
					NOW
				)
			).kind
		).toBe('signed-in');
	});

	it('gives a provider member no password until an admin sets one', async () => {
		const database = testDatabase();
		const admin = await addTestUser(database, {
			email: 'jack@example.com',
			role: 'admin',
			password: PASSWORD
		});
		const member = await addTestUser(database, {
			email: 'priya@example.com',
			role: 'member',
			password: null
		});
		expect(
			await signInWithPassword(
				database,
				{ email: 'priya@example.com', password: PASSWORD, remember: false },
				CLIENT,
				NOW
			)
		).toEqual({ kind: 'refused', message: WRONG_DETAILS });
		expect((await setPassword(database, changedBy(admin.id), member.id, PASSWORD, NOW)).kind).toBe(
			'done'
		);
		expect(
			(
				await signInWithPassword(
					database,
					{ email: 'priya@example.com', password: PASSWORD, remember: false },
					CLIENT,
					NOW
				)
			).kind
		).toBe('signed-in');
	});
});

describe('keep me signed in (SPEC-PHONE-SESSIONS part B)', () => {
	const EMAIL = 'ada@example.com';
	const STEP_MS = 30_000;

	async function admin() {
		const database = testDatabase();
		const user = await addTestUser(database, { email: EMAIL, role: 'admin', password: PASSWORD });
		const remembered = () =>
			database
				.select()
				.from(consoleSessions)
				.all()
				.map((row) => row.remembered);
		const password = (remember: boolean, at: number) =>
			signInWithPassword(database, { email: EMAIL, password: PASSWORD, remember }, CLIENT, at);
		return { database, user, remembered, password };
	}

	it.each([true, false])('PS7: a password alone keeps the choice (%s)', async (remember) => {
		const { remembered, password } = await admin();
		expect((await password(remember, NOW)).kind).toBe('signed-in');
		expect(remembered()).toEqual([remember]);
	});

	it.each([true, false])('PS7: the code step keeps the choice (%s)', async (remember) => {
		const { database, user, remembered, password } = await admin();
		await turnOnTwoFactor(database, user, NOW);
		const at = NOW + 4 * STEP_MS;
		const first = await password(remember, at);
		if (first.kind !== 'second-step') throw new Error(first.kind);
		const code = codeFor(database, user.id, at);
		const { token } = first.challenge;
		expect(answerCodeStep(database, SECRETS_KEY, token, code, CLIENT, at).kind).toBe('signed-in');
		expect(remembered()).toEqual([remember]);
	});

	it.each([true, false])('PS7: the set-up step keeps the choice (%s)', async (remember) => {
		const { database, user, remembered, password } = await admin();
		updateSettingAsSystem(database, 'twoFactorSignIn', 'admins', 'test', NOW);
		const first = await password(remember, NOW);
		if (first.kind !== 'second-step') throw new Error(first.kind);
		const { token } = first.challenge;
		setUpStepKey(database, SECRETS_KEY, token, NOW);
		const code = codeFor(database, user.id, NOW);
		const done = await answerSetUpStep(database, SECRETS_KEY, token, code, CLIENT, NOW);
		expect(done.kind).toBe('signed-in');
		expect(remembered()).toEqual([remember]);
	});

	it('PS7: first-run setup and invitations are never remembered, with or without a second step', async () => {
		const { database, user, remembered } = await admin();
		expect(sessionOrChallenge(database, user, CLIENT, NOW).kind).toBe('session');
		expect(remembered()).toEqual([false]);
		updateSettingAsSystem(database, 'twoFactorSignIn', 'admins', 'test', NOW);
		const next = sessionOrChallenge(database, user, CLIENT, NOW);
		if (next.kind !== 'challenge') throw new Error(next.kind);
		expect(findChallenge(database, next.challenge.token, 'set-up', NOW)).toEqual({
			kind: 'active',
			userId: user.id,
			first: { method: 'password', remember: false }
		});
	});
});

describe('attempts sent together (SPEC-SECURITY-HARDENING A2)', () => {
	it('SH2: twenty wrong passwords sent together check no more than the limit', async () => {
		const database = testDatabase();
		await addTestUser(database, { email: 'jack@example.com', role: 'admin', password: PASSWORD });
		const results = await Promise.all(
			Array.from({ length: 20 }, () =>
				signInWithPassword(
					database,
					{ email: 'jack@example.com', password: 'guess guess guess', remember: false },
					CLIENT,
					NOW
				)
			)
		);
		const messages = results.map((result) => (result.kind === 'refused' ? result.message : ''));
		expect(messages.filter((message) => message === WRONG_DETAILS)).toHaveLength(
			EMAIL_LIMIT.failures
		);
		expect(messages.filter((message) => message === PAUSED)).toHaveLength(
			20 - EMAIL_LIMIT.failures
		);
	});

	it('SH2: a right password leaves nothing counted', async () => {
		const database = testDatabase();
		await addTestUser(database, { email: 'jack@example.com', role: 'admin', password: PASSWORD });
		for (let attempt = 0; attempt < EMAIL_LIMIT.failures * 2; attempt += 1) {
			const result = await signInWithPassword(
				database,
				{ email: 'jack@example.com', password: PASSWORD, remember: false },
				CLIENT,
				NOW
			);
			expect(result.kind).toBe('signed-in');
		}
		expect(database.select().from(signInFailures).all()).toHaveLength(0);
	});
});

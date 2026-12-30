import { describe, expect, it } from 'vitest';
import { SECRETS_KEY } from '#tests/helpers/email.ts';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import { addTestUser, CLIENT, NOW, PASSWORD } from '#tests/helpers/people.ts';
import { codeFor, turnOnTwoFactor } from '#tests/helpers/two-factor.ts';
import { listAudit } from '../audit/audit.ts';
import { signInWithPassword } from './password-sign-in.ts';
import { reconfirmSignIn, signInCheck } from './recent-sign-in.ts';
import { startSession } from './sessions.ts';
import { EMAIL_LIMIT, PAUSED } from './sign-in-limits.ts';

const TEN_MINUTES = 10 * 60_000;
const LATER = NOW + 20 * 60_000;

async function signedInWithTwoFactor() {
	const database = testDatabase();
	const user = await addTestUser(database, {
		email: 'ada@example.com',
		role: 'admin',
		password: PASSWORD
	});
	const codes = await turnOnTwoFactor(database, user, NOW);
	const { token } = startSession(database, user.id, false, CLIENT, NOW);
	return { database, user, codes, token };
}

describe('the recent sign-in check with two-factor on (SPEC-TWO-FACTOR TF13)', () => {
	it('asks for an authenticator code instead of the password', async () => {
		const { database, user, token } = await signedInWithTwoFactor();
		expect(signInCheck(database, token, user.id, TEN_MINUTES, NOW + 60_000)).toEqual({
			kind: 'recent'
		});
		expect(signInCheck(database, token, user.id, TEN_MINUTES, LATER)).toEqual({ kind: 'code' });
	});

	it('accepts a right code, which makes the session recent again', async () => {
		const { database, user, token } = await signedInWithTwoFactor();
		const result = await reconfirmSignIn(
			database,
			SECRETS_KEY,
			{
				token,
				userId: user.id,
				recheck: { kind: 'code', code: codeFor(database, user.id, LATER) },
				ip: CLIENT.ip
			},
			LATER
		);
		expect(result).toEqual({ kind: 'confirmed' });
		expect(signInCheck(database, token, user.id, TEN_MINUTES, LATER + 1000)).toEqual({
			kind: 'recent'
		});
		expect(listAudit(database, 1)[0]).toMatchObject({ kind: 'code-confirmed' });
	});

	it('refuses the password, and a recovery code, when two-factor is on', async () => {
		const { database, user, token, codes } = await signedInWithTwoFactor();
		const password = await reconfirmSignIn(
			database,
			SECRETS_KEY,
			{ token, userId: user.id, recheck: { kind: 'password', password: PASSWORD }, ip: CLIENT.ip },
			LATER
		);
		expect(password).toMatchObject({ kind: 'refused', status: 403 });
		const recovery = await reconfirmSignIn(
			database,
			SECRETS_KEY,
			{ token, userId: user.id, recheck: { kind: 'code', code: codes[0] ?? '' }, ip: CLIENT.ip },
			LATER
		);
		expect(recovery).toMatchObject({ kind: 'refused', status: 403 });
		expect(signInCheck(database, token, user.id, TEN_MINUTES, LATER)).toEqual({ kind: 'code' });
	});

	it('counts wrong codes toward the sign-in pauses', async () => {
		const { database, user, token } = await signedInWithTwoFactor();
		const wrong = codeFor(database, user.id, LATER) === '000000' ? '111111' : '000000';
		for (let attempt = 0; attempt < EMAIL_LIMIT.failures; attempt += 1) {
			await reconfirmSignIn(
				database,
				SECRETS_KEY,
				{ token, userId: user.id, recheck: { kind: 'code', code: wrong }, ip: CLIENT.ip },
				LATER
			);
		}
		const paused = await reconfirmSignIn(
			database,
			SECRETS_KEY,
			{
				token,
				userId: user.id,
				recheck: { kind: 'code', code: codeFor(database, user.id, LATER) },
				ip: CLIENT.ip
			},
			LATER
		);
		expect(paused).toMatchObject({ kind: 'refused', status: 429 });
	});

	it('RC13: a used code says so and never pauses anyone; a wrong one still counts', async () => {
		const { database, user, token } = await signedInWithTwoFactor();
		const used = codeFor(database, user.id, LATER);
		const type = (code: string) =>
			reconfirmSignIn(
				database,
				SECRETS_KEY,
				{ token, userId: user.id, recheck: { kind: 'code', code }, ip: CLIENT.ip },
				LATER
			);
		expect(await type(used)).toEqual({ kind: 'confirmed' });
		for (let attempt = 0; attempt < EMAIL_LIMIT.failures + 1; attempt += 1) {
			expect(await type(used)).toEqual({
				kind: 'refused',
				status: 403,
				message: 'You have already used that code. Wait for your app to show the next one.'
			});
		}
		const wrong = used === '000000' ? '111111' : '000000';
		for (let attempt = 0; attempt < EMAIL_LIMIT.failures; attempt += 1) {
			expect(await type(wrong)).toMatchObject({ kind: 'refused', status: 403 });
		}
		expect(await type(wrong)).toMatchObject({ kind: 'refused', status: 429 });
	});

	it('still asks for the password without two-factor', async () => {
		const database = testDatabase();
		const user = await addTestUser(database, {
			email: 'pat@example.com',
			role: 'member',
			password: PASSWORD
		});
		const { token } = startSession(database, user.id, false, CLIENT, NOW);
		expect(signInCheck(database, token, user.id, TEN_MINUTES, LATER)).toEqual({ kind: 'password' });
		const result = await reconfirmSignIn(
			database,
			SECRETS_KEY,
			{ token, userId: user.id, recheck: { kind: 'password', password: PASSWORD }, ip: CLIENT.ip },
			LATER
		);
		expect(result).toEqual({ kind: 'confirmed' });
	});
});

describe('its own failure counter (SPEC-SECURITY-HARDENING A3)', () => {
	async function signedInWithPassword() {
		const database = testDatabase();
		const user = await addTestUser(database, {
			email: 'pat@example.com',
			role: 'member',
			password: PASSWORD
		});
		const { token } = startSession(database, user.id, false, CLIENT, NOW);
		const prove = (password: string) =>
			reconfirmSignIn(
				database,
				SECRETS_KEY,
				{ token, userId: user.id, recheck: { kind: 'password', password }, ip: CLIENT.ip },
				LATER
			);
		const signIn = (password: string) =>
			signInWithPassword(database, { email: user.email, password, remember: false }, CLIENT, LATER);
		return { prove, signIn };
	}

	it('SH3: failures at the sign-in page never pause someone already signed in', async () => {
		const { prove, signIn } = await signedInWithPassword();
		for (let attempt = 0; attempt < EMAIL_LIMIT.failures; attempt += 1) {
			await signIn('a stranger guessing');
		}
		expect(await signIn(PASSWORD)).toEqual({ kind: 'refused', message: PAUSED });
		expect(await prove(PASSWORD)).toEqual({ kind: 'confirmed' });
		// Proving who you are does not lift the stranger's pause either.
		expect(await signIn(PASSWORD)).toEqual({ kind: 'refused', message: PAUSED });
	});

	it('SH3: nor the other way round, and the re-check still pauses', async () => {
		const { prove, signIn } = await signedInWithPassword();
		for (let attempt = 0; attempt < EMAIL_LIMIT.failures; attempt += 1) {
			expect(await prove('a wrong password')).toMatchObject({ status: 403 });
		}
		expect(await prove(PASSWORD)).toMatchObject({ kind: 'refused', status: 429 });
		expect((await signIn(PASSWORD)).kind).toBe('signed-in');
		expect(await prove(PASSWORD)).toMatchObject({ kind: 'refused', status: 429 });
	});

	it('SH2: twenty wrong answers sent together check no more than the limit', async () => {
		const { prove } = await signedInWithPassword();
		const results = await Promise.all(Array.from({ length: 20 }, () => prove('a wrong password')));
		expect(
			results.filter((result) => result.kind === 'refused' && result.status === 403)
		).toHaveLength(EMAIL_LIMIT.failures);
	});
});

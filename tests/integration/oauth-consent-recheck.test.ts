import { isActionFailure } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as SafeFetch from '#lib/server/services/oauth/safe-fetch.ts';
import { database } from '#lib/server/database/app-database.ts';
import { auditEntries, oauthGrants, serverLogRecords } from '#lib/server/database/schema.ts';
import { FORM_ACTION_HEADER } from '#lib/server/hooks/security-headers.ts';
import { recheckRefusal } from '#lib/server/services/auth/recheck.ts';
import { SESSION_COOKIE, startSession } from '#lib/server/services/auth/sessions.ts';
import { stopStoringServerLogs, storeServerLogs } from '#lib/server/services/logs/server-log.ts';
import { toConsoleUser } from '#lib/server/services/users/users.ts';
import {
	CLAUDE_CODE_DOCUMENT,
	CLAUDE_CODE_ID,
	documentServer,
	enableMcp,
	invoke,
	ORIGIN,
	pkcePair,
	RESOURCE,
	setByLastCall,
	thrown,
	type EventOptions
} from '#tests/helpers/mcp.ts';
import { SECRETS_KEY } from '#tests/helpers/email.ts';
import { addTestUser, CLIENT, PASSWORD } from '#tests/helpers/people.ts';
import { codeFor, turnOnTwoFactor } from '#tests/helpers/two-factor.ts';
import { actions, load } from '../../src/routes/oauth/authorize/+page.server.ts';

/**
 * Allowing an AI assistant is a security change (SPEC-RECHECK A3, RC3): the consent page asks who
 * is there every time, and a refused attempt keeps the assistant's request.
 */

vi.mock('#lib/server/services/oauth/safe-fetch.ts', async (original) => ({
	...(await original<typeof SafeFetch>()),
	safeFetchJson: (url: string) =>
		documentServer({ [CLAUDE_CODE_ID]: CLAUDE_CODE_DOCUMENT }).fetchJson(url)
}));

const MINUTE = 60_000;
const CALLBACK = 'http://localhost:4567/callback';
const WRONG = 'not-the-password-3c1f';
let adminId: string;
const connectors: string[] = [];

beforeAll(async () => {
	storeServerLogs(database, 'consent-recheck');
	adminId = (
		await addTestUser(database, { email: 'ada@example.com', role: 'admin', password: null })
	).id;
});

afterAll(() => {
	stopStoringServerLogs();
});

async function person(password: string | null, minutesAgo: number) {
	const email = `consent-${crypto.randomUUID()}@example.com`;
	const added = await addTestUser(database, { email, role: 'member', password });
	connectors.push(added.id);
	enableMcp(database, adminId, connectors);
	const at = Date.now() - minutesAgo * MINUTE;
	return {
		added,
		user: toConsoleUser(added),
		token: startSession(database, added.id, true, CLIENT, at).token
	};
}

type Who = Awaited<ReturnType<typeof person>>;

function request(): string {
	return new URLSearchParams({
		response_type: 'code',
		client_id: CLAUDE_CODE_ID,
		redirect_uri: CALLBACK,
		code_challenge: pkcePair().challenge,
		code_challenge_method: 'S256',
		state: 'the-state',
		resource: RESOURCE,
		scope: 'machines:read offline_access'
	}).toString();
}

function options(who: Who, answer: Record<string, string> | undefined): EventOptions {
	const cookie = `${SESSION_COOKIE}=${who.token}`;
	return {
		method: answer === undefined ? 'GET' : 'POST',
		headers:
			answer === undefined
				? { cookie }
				: { cookie, origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
		body: answer === undefined ? null : new URLSearchParams(answer).toString(),
		session: { kind: 'signed-in', user: who.user },
		address: '203.0.113.77'
	};
}

/** Presses Allow or Cancel; a refusal comes back as its status and what the page gets. */
async function press(
	who: Who,
	button: 'allow' | 'cancel',
	query: string,
	answer: Record<string, string>
) {
	const result = await thrown(() =>
		invoke(actions[button], `/oauth/authorize?/${button}&${query}`, options(who, answer), {})
	);
	return result.kind === 'returned' && isActionFailure(result.value)
		? { kind: 'refused' as const, status: result.value.status, data: result.value.data }
		: result;
}

const show = (who: Who, search: string) =>
	thrown(() => invoke(load, `/oauth/authorize?${search}`, options(who, undefined), {}));

const grantsOf = (who: Who) =>
	database.select().from(oauthGrants).where(eq(oauthGrants.userId, who.added.id)).all();

const NEEDS_PASSWORD = 'This change needs to know it is you. Type your password to make it.';
const allowed = { kind: 'redirect', location: expect.stringContaining('code=') as unknown };

describe('RC3: allowing an AI assistant asks every time', () => {
	it('RC3: the page asks for the password just after signing in, and Allow without it is refused', async () => {
		const who = await person(PASSWORD, 0);
		const query = request();
		expect(await show(who, query)).toMatchObject({
			value: { proof: { kind: 'password', message: NEEDS_PASSWORD } }
		});
		expect(await press(who, 'allow', query, {})).toEqual({
			kind: 'refused',
			status: 403,
			data: { kind: 'recheck', message: NEEDS_PASSWORD }
		});
		expect(grantsOf(who)).toEqual([]);
	});

	it('RC3: a wrong password is refused, the request and its redirect policy stay, and the right one connects', async () => {
		const who = await person(PASSWORD, 0);
		const query = request();
		const refused = await press(who, 'allow', query, { password: WRONG });
		expect(refused).toEqual({
			kind: 'refused',
			status: 403,
			data: { kind: 'recheck', message: 'That password is not right.' }
		});
		expect(grantsOf(who)).toEqual([]);
		// The page the browser is left on: SvelteKit loads it from the address the form posted to.
		const after = await show(who, `/allow&${query}`);
		expect(after).toMatchObject({
			value: { view: { kind: 'ask' }, request: query, proof: { kind: 'password' } }
		});
		expect(setByLastCall.get(FORM_ACTION_HEADER)).toBe(new URL(CALLBACK).origin);
		const back = await press(who, 'allow', query, { password: PASSWORD });
		expect(back).toEqual(allowed);
		expect(JSON.stringify(back)).toContain('state=the-state');
		// That answer was for this assistant only.
		expect(await press(who, 'allow', request(), {})).toMatchObject({ kind: 'refused' });
	});

	it('RC3: with two-factor on, only an authenticator code connects', async () => {
		const who = await person(PASSWORD, 0);
		await turnOnTwoFactor(database, who.added, Date.now() - 5 * MINUTE);
		const query = request();
		expect(await show(who, query)).toMatchObject({ value: { proof: { kind: 'code' } } });
		expect(await press(who, 'allow', query, { password: PASSWORD })).toMatchObject({
			kind: 'refused',
			status: 403
		});
		const code = codeFor(database, who.added.id, Date.now());
		expect(await press(who, 'allow', query, { code: ` ${code} ` })).toEqual(allowed);
	});

	it('RC5: someone with no password has 10 minutes, then must sign in again', async () => {
		const query = request();
		const fresh = await person(null, 9);
		expect(await show(fresh, query)).toMatchObject({ value: { proof: { kind: 'none' } } });
		expect(await press(fresh, 'allow', query, {})).toEqual(allowed);
		const stale = await person(null, 11);
		const message = 'This change needs to know it is you. Sign out and sign in again to make it.';
		expect(await show(stale, query)).toMatchObject({
			value: { proof: { kind: 'sign-in-again', message } }
		});
		expect(await press(stale, 'allow', query, {})).toMatchObject({
			kind: 'refused',
			data: { kind: 'recheck', message }
		});
		expect(grantsOf(stale)).toEqual([]);
	});

	it('RC3: five wrong answers pause it, even for the right one', async () => {
		const who = await person(PASSWORD, 0);
		const query = request();
		for (let attempt = 0; attempt < 5; attempt += 1) {
			await press(who, 'allow', query, { password: WRONG });
		}
		expect(await press(who, 'allow', query, { password: PASSWORD })).toMatchObject({
			kind: 'refused',
			status: 429,
			data: { kind: 'paused' }
		});
		expect(grantsOf(who)).toEqual([]);
	});

	it('RC14: an answer typed for something else a moment ago does not cover it', async () => {
		const who = await person(PASSWORD, 0);
		const asking = {
			database,
			secretsKey: SECRETS_KEY,
			user: who.user,
			sessionToken: who.token,
			ip: CLIENT.ip,
			now: Date.now()
		};
		const typed = { kind: 'password' as const, password: PASSWORD };
		expect(await recheckRefusal(asking, 'change', typed)).toBeUndefined();
		expect(await recheckRefusal(asking, 'change', { kind: 'none' })).toBeUndefined();
		const query = request();
		expect(await show(who, query)).toMatchObject({ value: { proof: { kind: 'password' } } });
		expect(await press(who, 'allow', query, {})).toMatchObject({ kind: 'refused', status: 403 });
		expect(grantsOf(who)).toEqual([]);
	});

	it('RC3: Cancel never asks', async () => {
		const who = await person(PASSWORD, 60 * 24);
		expect(await press(who, 'cancel', request(), {})).toEqual({
			kind: 'redirect',
			location: expect.stringContaining('error=access_denied') as unknown
		});
	});

	it('RC3: no answer reaches the server log or Activity', async () => {
		const who = await person(PASSWORD, 0);
		await press(who, 'allow', request(), { password: WRONG });
		await press(who, 'allow', request(), { password: PASSWORD });
		const kept = JSON.stringify([
			database.select().from(serverLogRecords).all(),
			database.select().from(auditEntries).all()
		]);
		expect(kept).toContain('allowed by person');
		expect(kept).not.toContain(WRONG);
		expect(kept).not.toContain(PASSWORD);
	});
});

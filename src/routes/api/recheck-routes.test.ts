import { globSync, readFileSync } from 'node:fs';
import type { RequestEvent } from '@sveltejs/kit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import { database } from '#lib/server/database/app-database.ts';
import { users } from '#lib/server/database/schema.ts';
import { clientAddress } from '#lib/server/hooks/client-address.ts';
import { startSession } from '#lib/server/services/auth/sessions.ts';
import { toConsoleUser } from '#lib/server/services/users/users.ts';
import { enrolFakeAgent } from '#tests/helpers/fake-agent.ts';
import { disconnectFakeAgents, fakeAgent } from '#tests/helpers/files-agent.ts';
import { sessionRelay } from '#lib/server/services/sessions/relay.ts';
import { addTestUser, CLIENT, PASSWORD } from '#tests/helpers/people.ts';
import { eventFor } from '#tests/helpers/route-event.ts';

/**
 * Proving who you are again (SPEC-RECHECK part A), through the routes: opening something after 12
 * hours, and every security change, unless an answer was typed in the last 10 minutes.
 */

/** Paths with forward slashes on Windows too. */
const filesLike = (pattern: string) => globSync(pattern).map((file) => file.replaceAll('\\', '/'));

const HOUR = 3_600_000;
const ID = '11111111-1111-4111-8111-111111111111';

afterEach(() => {
	disconnectFakeAgents();
	vi.useRealTimers();
});

type Handler = (event: unknown) => Response | Promise<Response>;
type Module = Record<string, unknown>;

const ROUTES = import.meta.glob<Module>('./**/+server.ts');

/** A handler by its route folder, such as `users/[id=uuid]`, and method. */
async function handlerOf(folder: string, method: string): Promise<Handler> {
	const module = await ROUTES[`./${folder}/+server.ts`]?.();
	const handler = module?.[method];
	if (typeof handler !== 'function') throw new Error(`${folder} has no ${method}`);
	return handler as Handler;
}

async function person(password: string | null, hoursAgo: number) {
	const email = `recheck-${crypto.randomUUID()}@example.com`;
	const user: ConsoleUser = toConsoleUser(
		await addTestUser(database, { email, role: 'admin', password })
	);
	const { token } = startSession(database, user.id, true, CLIENT, Date.now() - hoursAgo * HOUR);
	return { user, token };
}

type Who = Awaited<ReturnType<typeof person>>;

async function call(
	who: Who,
	folder: string,
	method: string,
	options: { id: string; query: string; body: unknown }
): Promise<{ status: number; body: unknown }> {
	const handler = await handlerOf(folder, method);
	const event = eventFor(who.user, {
		params: { id: options.id },
		token: who.token,
		method,
		query: options.query,
		body: options.body
	}) as RequestEvent;
	// Every route runs behind the client address hook.
	const response = await clientAddress({ event, resolve: () => Promise.resolve(handler(event)) });
	return { status: response.status, body: await response.json() };
}

const answer = (who: Who, password: string) =>
	call(who, 'account/recheck', 'POST', {
		id: ID,
		query: '',
		body: { recheck: { kind: 'password', password } }
	});

const TERMINAL = { kind: 'terminal', shell: 'bash', cols: 80, rows: 24 };
const OPENERS = [
	{
		name: 'a terminal',
		folder: 'machines/[id]/sessions',
		method: 'POST',
		query: '',
		body: TERMINAL
	},
	{
		name: 'a desktop',
		folder: 'machines/[id]/sessions',
		method: 'POST',
		query: '',
		body: { kind: 'desktop', mode: 'watch' }
	},
	{
		name: 'files',
		folder: 'machines/[id]/files/roots',
		method: 'GET',
		query: '',
		body: undefined
	},
	{
		name: 'a download',
		folder: 'machines/[id]/files/download',
		method: 'GET',
		query: '?path=/srv/data.bin',
		body: undefined
	},
	{
		name: 'storage',
		folder: 'machines/[id]/storage/summary',
		method: 'GET',
		query: '',
		body: undefined
	},
	{
		name: "the local page's code",
		folder: 'machines/[id]/local-code',
		method: 'POST',
		query: '',
		body: undefined
	},
	{
		name: 'a share link',
		folder: 'machines/[id]/share-links',
		method: 'POST',
		query: '',
		body: {
			recipient: 'Dave',
			control: false,
			files: false,
			duration: '1h'
		}
	}
];

const asks = (ask: string, how: string) => ({
	status: 403,
	body: { message: expect.any(String) as unknown, recheck: { ask, answer: how } }
});

describe('RC1, RC2: opening something needs a check within 12 hours', () => {
	it.each(OPENERS)('RC1: $name is refused with the reason after 12 hours', async (opener) => {
		const machineId = enrolFakeAgent(database, Date.now()).machineId;
		const agent = fakeAgent(sessionRelay(), machineId);
		const stale = await person(PASSWORD, 13);
		const refused = await call(stale, opener.folder, opener.method, { ...opener, id: machineId });
		expect(refused).toEqual(asks('password', 'first'));
		expect(agent.live).toEqual([]);
		const providerOnly = await person(null, 13);
		expect(
			await call(providerOnly, opener.folder, opener.method, { ...opener, id: machineId })
		).toEqual(asks('sign-in-again', 'first'));
	});

	it('RC2: the right password opens it, and nothing asks again', async () => {
		const machineId = enrolFakeAgent(database, Date.now()).machineId;
		fakeAgent(sessionRelay(), machineId);
		const who = await person(PASSWORD, 13);
		expect(await answer(who, 'not my password')).toEqual(asks('password', 'first'));
		const roots = { id: machineId, query: '', body: undefined };
		expect((await call(who, 'machines/[id]/files/roots', 'GET', roots)).status).toBe(403);
		expect(await answer(who, PASSWORD)).toMatchObject({ status: 200 });
		expect((await call(who, 'machines/[id]/files/roots', 'GET', roots)).status).toBe(200);
	});

	it('RC2: five wrong answers pause it, and then nothing is asked for', async () => {
		const who = await person(PASSWORD, 13);
		for (let attempt = 0; attempt < 5; attempt += 1) {
			await answer(who, 'wrong');
		}
		const paused = await answer(who, PASSWORD);
		expect(paused.status).toBe(429);
		expect(paused.body).not.toHaveProperty('recheck');
	});
});

/** Every security change of A3, with a body its schema accepts where that is short to write. */
const CHANGES: { folder: string; method: string; body?: unknown }[] = [
	{ folder: 'users', method: 'POST' },
	{ folder: 'users/[id=uuid]/resume', method: 'POST' },
	{ folder: 'settings/addresses', method: 'PUT' },
	{ folder: 'settings/addresses', method: 'DELETE' },
	{ folder: 'settings/addresses/unblock', method: 'POST' },
	{ folder: 'settings/log-forwarding', method: 'PUT' },
	{ folder: 'settings/log-forwarding/test', method: 'POST' },
	{ folder: 'settings/risk-rules', method: 'POST' },
	{ folder: 'settings/risk-rules', method: 'PUT' },
	{ folder: 'settings/risk-rules', method: 'DELETE' },
	{ folder: 'settings/risk-rules/allowed', method: 'PUT' },
	{
		folder: 'users/[id=uuid]',
		method: 'PATCH',
		body: { action: 'set-details', name: 'New', email: 'new@example.com' }
	},
	{ folder: 'users/[id=uuid]', method: 'PATCH', body: { action: 'set-role', role: 'admin' } },
	{ folder: 'users/[id=uuid]', method: 'PATCH', body: { action: 'disable' } },
	{ folder: 'users/[id=uuid]', method: 'PATCH', body: { action: 'enable' } },
	{
		folder: 'users/[id=uuid]',
		method: 'PATCH',
		body: { action: 'set-password', password: 'a new long password' }
	},
	{ folder: 'users/[id=uuid]/groups', method: 'PATCH' },
	{ folder: 'users/[id=uuid]/invitation', method: 'POST' },
	{ folder: 'users/[id=uuid]/two-factor', method: 'DELETE' },
	{ folder: 'access-rules', method: 'POST' },
	{ folder: 'access-rules/[id=uuid]', method: 'PATCH' },
	{ folder: 'access-rules/[id=uuid]', method: 'DELETE' },
	{ folder: 'user-groups', method: 'POST' },
	{ folder: 'user-groups/[id=uuid]', method: 'PATCH' },
	{ folder: 'user-groups/[id=uuid]', method: 'DELETE' },
	{ folder: 'machine-groups', method: 'POST' },
	{ folder: 'machine-groups/[id=uuid]', method: 'PATCH' },
	{ folder: 'machine-groups/[id=uuid]', method: 'DELETE' },
	{ folder: 'machines/[id]/groups', method: 'PATCH' },
	{ folder: 'machines/[id]/reinstall-code', method: 'POST' },
	{ folder: 'machines/[id]', method: 'DELETE' },
	{ folder: 'identity-providers', method: 'POST' },
	{ folder: 'identity-providers/[id=uuid]', method: 'PATCH' },
	{ folder: 'identity-providers/[id=uuid]', method: 'DELETE' },
	{ folder: 'email/settings', method: 'PATCH' },
	{ folder: 'settings', method: 'PATCH', body: { key: 'twoFactorSignIn', value: 'required' } },
	{ folder: 'settings', method: 'PATCH', body: { key: 'localNetworkMode', value: true } },
	{ folder: 'settings', method: 'PATCH', body: { key: 'notASetting', value: true } },
	{ folder: 'settings/trusted-proxies', method: 'POST', body: { proxy: '10.0.0.2' } },
	{ folder: 'settings/trusted-proxies', method: 'DELETE', body: { proxy: '10.0.0.2' } },
	{ folder: 'local-certificate', method: 'POST' },
	{ folder: 'mcp/ai-access', method: 'PUT' },
	{ folder: 'mcp/settings', method: 'PUT' },
	{ folder: 'mcp/approvers', method: 'PUT' },
	{ folder: 'mcp/unattended', method: 'PUT', body: { allowed: true } },
	{ folder: 'diagnostics-tokens', method: 'POST' },
	{ folder: 'diagnostics-tokens/[id=uuid]', method: 'DELETE' }
];

/** Changing requests in the same folders that do not ask, each with why. */
const NOT_ASKED: Record<string, string> = {
	'machines/[id] PATCH': 'A name and a description: neither gives nor takes access.',
	'mcp/stop-all POST': 'The emergency stop: it only takes access away, and must be quick.',
	'mcp/grants/[id=uuid] DELETE': 'Disconnects an assistant: it only takes access away.',
	'email/test POST': 'Sends one email with the settings given; changes nothing.',
	'settings/donate-reminder POST': 'Not a security setting.',
	'account/recheck POST': 'It is the check itself.',
	'account/other-sessions DELETE': 'Signs the other browsers out: it only takes access away.',
	'account/providers/[id=uuid]/link POST': 'Asks within 10 minutes (SPEC-PHONE-SESSIONS G).',
	'account/two-factor/set-up POST': 'Turns nothing on: that takes the password and a code.',
	'account/two-factor POST': 'Takes the password and a code already.',
	'account/two-factor DELETE': 'Takes the password and a code already.',
	'account/two-factor/recovery-codes POST': 'Takes a code already.'
};

/** The folders under /api where a changing request is a security change unless listed above. */
const SECURITY_FOLDERS =
	/^(users|access-rules|user-groups|machine-groups|identity-providers|email|settings|local-certificate|mcp|diagnostics-tokens|account)(\/|$)|^machines\/\[id\](\/(groups|reinstall-code))?$/;

/** Every page that takes a form post, and why it asks or not: they are outside the table above. */
const FORM_PAGES: Record<string, string> = {
	'oauth/authorize':
		'Asks: allowing an AI assistant (tests/integration/oauth-consent-recheck.test.ts).',
	login: 'It is the sign-in.',
	'login/two-factor': 'It is the sign-in.',
	'login/two-factor/set-up': 'Part of the sign-in, after the password.',
	'login/forgot': 'Nobody is signed in: it emails a link.',
	'login/reset/[token]': 'Nobody is signed in: the emailed link is the proof.',
	'invite/[token]': 'Nobody is signed in: the invitation is the proof.',
	setup: 'Nobody is signed in: it makes the first admin.'
};

describe('RC3, RC11: every security change asks who is there', () => {
	it.each(CHANGES)('RC3: $method $folder asks just after signing in', async (change) => {
		const target = await person(PASSWORD, 0);
		const who = await person(PASSWORD, 0);
		const before = database.select().from(users).all();
		const options = { id: target.user.id, query: '', body: change.body ?? {} };
		expect(await call(who, change.folder, change.method, options)).toEqual(
			asks('password', 'with-request')
		);
		expect(database.select().from(users).all()).toEqual(before);
	});

	it('RC3: a new changing route in those folders is in the table, or exempt with a reason', async () => {
		const asked = new Set(CHANGES.map((change) => `${change.folder} ${change.method}`));
		const found: string[] = [];
		for (const file of filesLike('src/routes/api/**/+server.ts')) {
			const folder = file.replace('src/routes/api/', '').replace('/+server.ts', '');
			if (!SECURITY_FOLDERS.test(folder)) continue;
			const module = (await ROUTES[`./${folder}/+server.ts`]?.()) ?? {};
			for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
				if (method in module) found.push(`${folder} ${method}`);
			}
		}
		expect(found.sort()).toEqual([...asked, ...Object.keys(NOT_ASKED)].sort());
	});

	it('RC3: a new page that takes a form post is listed, with why it asks or not', () => {
		const found = filesLike('src/routes/**/+page.server.ts')
			.filter((file) => /export const actions\b/.test(readFileSync(file, 'utf8')))
			.map((file) => file.replace('src/routes/', '').replace('/+page.server.ts', ''));
		expect(found.sort()).toEqual(Object.keys(FORM_PAGES).sort());
	});

	it('RC3: the right answer makes the change; a wrong one asks again and counts', async () => {
		const target = await person(PASSWORD, 0);
		const who = await person(PASSWORD, 0);
		const disable = (password: string) =>
			call(who, 'users/[id=uuid]', 'PATCH', {
				id: target.user.id,
				query: '',
				body: { action: 'disable', recheck: { kind: 'password', password } }
			});
		expect(await disable('wrong')).toEqual(asks('password', 'with-request'));
		expect((await disable(PASSWORD)).status).toBe(200);
	});

	it('RC11: a typed answer covers the next changes for 10 minutes, in that browser only', async () => {
		const target = await person(PASSWORD, 0);
		const who = await person(PASSWORD, 0);
		const change = (from: Who, action: 'disable' | 'enable', typed: object = {}) =>
			call(from, 'users/[id=uuid]', 'PATCH', {
				id: target.user.id,
				query: '',
				body: { action, ...typed }
			});
		const typed = { recheck: { kind: 'password', password: PASSWORD } };
		expect((await change(who, 'disable', typed)).status).toBe(200);
		expect((await change(who, 'enable')).status).toBe(200);
		expect((await change(who, 'disable')).status).toBe(200);
		const elsewhere = startSession(database, who.user.id, true, CLIENT, Date.now());
		expect(await change({ ...who, token: elsewhere.token }, 'enable')).toEqual(
			asks('password', 'with-request')
		);
		vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ['Date'] });
		expect(await change(who, 'enable')).toEqual(asks('password', 'with-request'));
	});

	it('RC3: your own password and a general setting do not ask', async () => {
		const who = await person(PASSWORD, 0);
		const own = await call(who, 'users/[id=uuid]', 'PATCH', {
			id: who.user.id,
			query: '',
			body: {
				action: 'set-own-password',
				current: { kind: 'password', password: 'wrong' },
				password: 'a new long password'
			}
		});
		expect(own).toEqual({ status: 403, body: { message: 'Your current password is not right.' } });
		const general = await call(who, 'settings', 'PATCH', {
			id: ID,
			query: '',
			body: { key: 'connectedNotice', value: true }
		});
		expect(general.status).toBe(200);
	});
});

describe('RC4, RC5: coming back, and people with no password', () => {
	it('RC4: a browser ticket for a running session never asks', async () => {
		const machineId = enrolFakeAgent(database, Date.now()).machineId;
		fakeAgent(sessionRelay(), machineId);
		const who = await person(PASSWORD, 0);
		const opened = await call(who, 'machines/[id]/sessions', 'POST', {
			id: machineId,
			query: '',
			body: TERMINAL
		});
		const { sessionId } = opened.body as { sessionId: string };
		vi.useFakeTimers({ now: Date.now() + 200 * HOUR, toFake: ['Date'] });
		const ticket = Object.keys(ROUTES)
			.map((path) => path.replace('./', '').replace('/+server.ts', ''))
			.find((folder) => folder.endsWith('/browser-ticket'));
		expect(
			await call(who, ticket ?? '', 'POST', { id: sessionId, query: '', body: undefined })
		).toMatchObject({ status: 200 });
	});

	it('RC5: a provider-only admin has 10 minutes for a change, then must sign in again', async () => {
		const target = await person(PASSWORD, 0);
		const disable = (who: Who) =>
			call(who, 'users/[id=uuid]', 'PATCH', {
				id: target.user.id,
				query: '',
				body: { action: 'disable' }
			});
		expect(await disable(await person(null, 0.2))).toEqual(asks('sign-in-again', 'with-request'));
		expect((await disable(await person(null, 0.1))).status).toBe(200);
	});
});

import { afterEach, describe, expect, it } from 'vitest';
import { database } from '#lib/server/database/app-database.ts';
import { listAudit } from '#lib/server/services/audit/audit.ts';
import { startSession } from '#lib/server/services/auth/sessions.ts';
import { unseenAlerts } from '#lib/server/services/notifications/security-alerts.ts';
import {
	saveTrustedProxies,
	trustedProxies
} from '#lib/server/services/settings/trusted-proxies.ts';
import { toConsoleUser } from '#lib/server/services/users/users.ts';
import { addTestUser, CLIENT, PASSWORD } from '#tests/helpers/people.ts';
import { arriving } from '#tests/helpers/proxied-event.ts';
import { eventFor } from '#tests/helpers/route-event.ts';
import { DELETE, POST } from './+server.ts';

/** Trusting, adding and removing proxies (SPEC-PROXY PX6). */

const PROXY = '172.18.0.2';
const CLIENT_ADDRESS = '203.0.113.9';

afterEach(() => {
	for (const proxy of trustedProxies(database)) {
		saveTrustedProxies(database, 'test', { kind: 'remove', proxy }, () => undefined, Date.now());
	}
});

async function person(role: 'admin' | 'member') {
	const user = toConsoleUser(
		await addTestUser(database, {
			email: `trust-${crypto.randomUUID()}@example.com`,
			role,
			password: PASSWORD
		})
	);
	return { user, token: startSession(database, user.id, true, CLIENT, Date.now()).token };
}

type Who = Awaited<ReturnType<typeof person>>;

const ANSWER = { recheck: { kind: 'password', password: PASSWORD } };

async function send(who: Who, method: 'POST' | 'DELETE', body: object) {
	const handler = (method === 'POST' ? POST : DELETE) as (event: unknown) => Promise<Response>;
	const response = await handler(
		eventFor(who.user, { params: {}, token: who.token, method, query: '', body })
	);
	const reply: unknown = await response.json();
	return { status: response.status, body: reply };
}

/** The address the next request through the proxy is recorded with. */
const recordedNow = () =>
	arriving({ connection: PROXY, forwardedFor: CLIENT_ADDRESS }, { user: null, form: {} }, (event) =>
		event.getClientAddress()
	);

const lastProxyAudit = () =>
	listAudit(database, 50).find(({ target }) => target === 'Trusted proxies');

describe('PX6: the trusted proxies route', () => {
	it.each(['POST', 'DELETE'] as const)('PX6: %s asks who it is first', async (method) => {
		const who = await person('admin');
		const refused = await send(who, method, { proxy: PROXY });
		expect(refused.status).toBe(403);
		expect(refused.body).toMatchObject({ recheck: { ask: 'password', answer: 'with-request' } });
		expect(await recordedNow()).toBe(PROXY);
	});

	it.each(['POST', 'DELETE'] as const)('PX6: %s is for admins', async (method) => {
		const refused = await send(await person('member'), method, { proxy: PROXY, ...ANSWER });
		expect(refused.status).toBe(403);
		expect(refused.body).not.toHaveProperty('recheck');
	});

	it('PX6: trusting and removing work at once, with the old and new lists in the audit log', async () => {
		const who = await person('admin');
		expect(await recordedNow()).toBe(PROXY);
		expect(await send(who, 'POST', { proxy: '172.18.0.7/16', ...ANSWER })).toEqual({
			status: 200,
			body: { proxies: ['172.18.0.0/16'] }
		});
		expect(await recordedNow()).toBe(CLIENT_ADDRESS);
		expect(lastProxyAudit()).toMatchObject({
			kind: 'setting-changed',
			actorUserId: who.user.id,
			detail: { from: 'none', to: '172.18.0.0/16' }
		});

		await send(who, 'POST', { proxy: '198.51.100.7', ...ANSWER });
		expect(lastProxyAudit()?.detail).toEqual({
			from: '172.18.0.0/16',
			to: '172.18.0.0/16, 198.51.100.7'
		});
		expect(await send(who, 'DELETE', { proxy: '172.18.0.0/16', ...ANSWER })).toEqual({
			status: 200,
			body: { proxies: ['198.51.100.7'] }
		});
		expect(await recordedNow()).toBe(PROXY);
		expect(lastProxyAudit()?.detail).toEqual({
			from: '172.18.0.0/16, 198.51.100.7',
			to: '198.51.100.7'
		});
	});

	it('PX6: every admin is alerted', async () => {
		const who = await person('admin');
		const other = await person('admin');
		await send(who, 'POST', { proxy: PROXY, ...ANSWER });
		await send(who, 'DELETE', { proxy: PROXY, ...ANSWER });
		for (const { user } of [who, other]) {
			expect(unseenAlerts(database, user.id).map(({ summary }) => summary)).toEqual([
				'A setting changed: Trusted proxies.',
				'A setting changed: Trusted proxies.'
			]);
		}
	});

	it('PX7: a refused entry changes nothing and says why', async () => {
		const who = await person('admin');
		const before = lastProxyAudit()?.id;
		expect(await send(who, 'POST', { proxy: '10.0.0.0/8', ...ANSWER })).toEqual({
			status: 400,
			body: {
				message: 'That range is too wide. Use /16 to /32 for IPv4, or /48 to /128 for IPv6.'
			}
		});
		expect(await send(who, 'DELETE', { proxy: '10.0.0.1', ...ANSWER })).toEqual({
			status: 404,
			body: { message: '10.0.0.1 is not in the list any more.' }
		});
		expect((await send(who, 'POST', ANSWER)).status).toBe(400);
		expect(unseenAlerts(database, who.user.id)).toEqual([]);
		expect(lastProxyAudit()?.id).toBe(before);
	});
});

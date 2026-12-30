import { afterEach, describe, expect, it } from 'vitest';
import { database } from '#lib/server/database/app-database.ts';
import { logForwarding } from '#lib/server/database/schema.ts';
import { listAudit } from '#lib/server/services/audit/audit.ts';
import { startSession } from '#lib/server/services/auth/sessions.ts';
import { unseenAlerts } from '#lib/server/services/notifications/security-alerts.ts';
import { toConsoleUser } from '#lib/server/services/users/users.ts';
import { streamSink, targetsOf } from '#tests/helpers/log-server.ts';
import { addTestUser, CLIENT, PASSWORD } from '#tests/helpers/people.ts';
import { eventFor } from '#tests/helpers/route-event.ts';
import { GET, PUT } from './+server.ts';
import { POST } from './test/+server.ts';

/** The log forwarding routes (SPEC-SECURITY-TAB ST15). */

const ANSWER = { recheck: { kind: 'password', password: PASSWORD } };
const SETTINGS = {
	enabled: false,
	host: '127.0.0.1',
	port: 6514,
	transport: 'tcp',
	caPem: null
};

afterEach(() => {
	database.delete(logForwarding).run();
});

async function person(role: 'admin' | 'member') {
	const user = toConsoleUser(
		await addTestUser(database, {
			email: `forward-${crypto.randomUUID()}@example.com`,
			role,
			password: PASSWORD
		})
	);
	return { user, token: startSession(database, user.id, true, CLIENT, Date.now()).token };
}

type Who = Awaited<ReturnType<typeof person>>;

const HANDLERS = { GET, PUT, POST };

async function send(who: Who, method: keyof typeof HANDLERS, body: object | undefined) {
	const handler = HANDLERS[method] as (event: unknown) => Promise<Response>;
	const response = await handler(
		eventFor(who.user, { params: {}, token: who.token, method, query: '', body })
	);
	const reply: unknown = await response.json();
	return { status: response.status, body: reply };
}

const saved = () => database.select().from(logForwarding).get();

describe('ST15: the log forwarding routes', () => {
	it.each(['PUT', 'POST'] as const)('ST15: %s asks who it is first', async (method) => {
		const refused = await send(await person('admin'), method, SETTINGS);
		expect(refused.status).toBe(403);
		expect(refused.body).toMatchObject({ recheck: { ask: 'password', answer: 'with-request' } });
		expect(saved()).toBeUndefined();
	});

	it.each(['GET', 'PUT', 'POST'] as const)('ST15: %s is for admins', async (method) => {
		const body = method === 'GET' ? undefined : { ...SETTINGS, ...ANSWER };
		const refused = await send(await person('member'), method, body);
		expect(refused.status).toBe(403);
		expect(refused.body).not.toHaveProperty('recheck');
		expect(saved()).toBeUndefined();
	});

	it('ST15: saves, audits and alerts; GET shows it', async () => {
		const who = await person('admin');
		const forwarding = { ...SETTINGS, lastSentAtIso: null, lastError: null };
		expect(await send(who, 'PUT', { ...SETTINGS, ...ANSWER })).toEqual({
			status: 200,
			body: { forwarding }
		});
		expect(await send(who, 'GET', undefined)).toEqual({ status: 200, body: { forwarding } });
		expect(listAudit(database, 50)).toContainEqual(
			expect.objectContaining({
				kind: 'setting-changed',
				target: 'Log forwarding',
				actorUserId: who.user.id
			})
		);
		expect(unseenAlerts(database, who.user.id).map(({ summary }) => summary)).toEqual([
			'A setting changed: Log forwarding.'
		]);
	});

	it('ST15: refuses bad settings with the reason', async () => {
		const who = await person('admin');
		expect(await send(who, 'PUT', { ...SETTINGS, port: 0, ...ANSWER })).toEqual({
			status: 400,
			body: { message: 'Enter a port from 1 to 65535.' }
		});
		expect(saved()).toBeUndefined();
	});

	it('ST14: the test message goes to the saved server, and says why it cannot', async () => {
		const who = await person('admin');
		const sink = await streamSink(0, undefined);
		await send(who, 'PUT', { ...SETTINGS, port: sink.port, ...ANSWER });
		expect(await send(who, 'POST', ANSWER)).toEqual({
			status: 200,
			body: { result: { kind: 'sent' } }
		});
		await expect.poll(() => targetsOf(sink)).toEqual(['A test message from BMuster']);
		await sink.close();
		expect(await send(who, 'POST', ANSWER)).toMatchObject({
			status: 200,
			body: { result: { kind: 'failed' } }
		});
	});
});

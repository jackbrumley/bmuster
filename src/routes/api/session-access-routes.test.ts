import { afterEach, describe, expect, it } from 'vitest';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import { database } from '#lib/server/database/app-database.ts';
import { startSession } from '#lib/server/services/auth/sessions.ts';
import { sessionRelay } from '#lib/server/services/sessions/relay.ts';
import { toConsoleUser } from '#lib/server/services/users/users.ts';
import { grantAccess } from '#tests/helpers/access.ts';
import { enrolFakeAgent } from '#tests/helpers/fake-agent.ts';
import { addTestUser, CLIENT, PASSWORD } from '#tests/helpers/people.ts';
import { eventFor } from '#tests/helpers/route-event.ts';
import { POST as signOutPost } from '../logout/+server.ts';
import { DELETE as deleteRule } from './access-rules/[id=uuid]/+server.ts';
import { DELETE as removeMachine } from './machines/[id]/+server.ts';
import { PATCH as changeUser } from './users/[id=uuid]/+server.ts';

/** Running sessions end in the request that takes the access away, not at the next look. */

const running: string[] = [];

afterEach(() => {
	for (const id of running.splice(0)) {
		sessionRelay().end(id, 'closed', 'The test ended.');
	}
});

async function person(role: 'admin' | 'member'): Promise<ConsoleUser> {
	const email = `access-${crypto.randomUUID()}@example.com`;
	return toConsoleUser(await addTestUser(database, { email, role, password: PASSWORD }));
}

async function setUp() {
	const admin = await person('admin');
	const pat = await person('member');
	const machineId = enrolFakeAgent(database, Date.now()).machineId;
	const { ruleId } = grantAccess(database, {
		adminId: admin.id,
		name: `Group ${pat.id}`,
		memberIds: [pat.id],
		machineIds: [machineId],
		permissions: ['view', 'terminal'],
		consent: 'unattended'
	});
	const { token } = startSession(database, pat.id, false, CLIENT, Date.now());
	const sessionId = crypto.randomUUID();
	running.push(sessionId);
	sessionRelay().start(
		{
			id: sessionId,
			machineId,
			userId: pat.id,
			userName: pat.name,
			viewer: { kind: 'user' },
			kind: 'terminal',
			shell: 'bash',
			ip: CLIENT.ip,
			openedAt: Date.now()
		},
		() => undefined,
		() => undefined
	);
	const adminToken = startSession(database, admin.id, false, CLIENT, Date.now()).token;
	return { admin, adminToken, pat, machineId, ruleId, token, sessionId };
}

const request = (
	user: ConsoleUser,
	params: Record<string, string>,
	token: string,
	body: unknown
): unknown => eventFor(user, { params, token, method: 'POST', query: '', body });

describe('access taken away ends sessions at once (SPEC-PHONE-SESSIONS C3)', () => {
	it('PS8: disabling the person', async () => {
		const { admin, adminToken, pat, sessionId } = await setUp();
		const event = request(admin, { id: pat.id }, adminToken, {
			action: 'disable',
			recheck: { kind: 'password', password: PASSWORD }
		});
		const response = await changeUser(event as Parameters<typeof changeUser>[0]);
		expect(response.status).toBe(200);
		expect(sessionRelay().endedSession(sessionId)?.reason).toBe('permission-removed');
	});

	it('PS8: deleting the access rule', async () => {
		const { admin, adminToken, ruleId, sessionId } = await setUp();
		const event = request(admin, { id: ruleId }, adminToken, {
			recheck: { kind: 'password', password: PASSWORD }
		});
		const response = await deleteRule(event as Parameters<typeof deleteRule>[0]);
		expect(response.status).toBe(200);
		expect(sessionRelay().endedSession(sessionId)?.reason).toBe('permission-removed');
	});

	it('PS8: removing the machine', async () => {
		const { admin, adminToken, machineId, sessionId } = await setUp();
		const event = request(admin, { id: machineId }, adminToken, {
			recheck: { kind: 'password', password: PASSWORD }
		});
		const response = await removeMachine(event as Parameters<typeof removeMachine>[0]);
		expect(response.status).toBe(200);
		expect(sessionRelay().endedSession(sessionId)?.reason).toBe('permission-removed');
	});

	it('PS8: signing out of the last console session', async () => {
		const { pat, token, sessionId } = await setUp();
		const event = request(pat, {}, token, {});
		await expect(async () =>
			signOutPost(event as Parameters<typeof signOutPost>[0])
		).rejects.toMatchObject({ status: 303 });
		expect(sessionRelay().endedSession(sessionId)?.reason).toBe('permission-removed');
	});
});

import { describe, expect, it } from 'vitest';
import { enrolFakeAgent, testDatabase } from '#tests/helpers/fake-agent.ts';
import { addTestUser, NOW } from '#tests/helpers/people.ts';
import { auditSessionOpened } from '../sessions/session-audit.ts';
import type { SessionRecord } from '../sessions/session-record.ts';
import { readMachineSessions } from './machine-sessions.ts';

const RUNNING = '22222222-2222-4222-8222-222222222222';
const LOST = '33333333-3333-4333-8333-333333333333';

describe("a machine's sessions (SPEC-DIAGNOSTICS 3, SPEC-LIVE LV4)", () => {
	it('LV4: only what the relay runs is running, and a guest has the name they gave', async () => {
		const database = testDatabase();
		const ada = await addTestUser(database, {
			email: 'ada@example.com',
			role: 'admin',
			password: null
		});
		const { machineId } = enrolFakeAgent(database, NOW);
		const session = {
			machineId,
			userId: ada.id,
			userName: 'Ada',
			kind: 'desktop',
			mode: 'watch',
			ip: '192.0.2.1',
			openedAt: NOW
		} as const;
		const records: SessionRecord[] = [
			{ ...session, id: LOST, viewer: { kind: 'user' } },
			{
				...session,
				id: RUNNING,
				userName: 'Dave (shared by Ada)',
				viewer: {
					kind: 'guest',
					shareLinkId: '44444444-4444-4444-8444-444444444444',
					sharedBy: { id: ada.id, name: 'Ada' },
					identity: { name: 'Dave', company: '' },
					userAgent: 'test'
				}
			}
		];
		for (const record of records) {
			auditSessionOpened(database, record, 'Test machine');
		}
		const sessions = readMachineSessions(
			database,
			{ userId: ada.id, via: 'console' },
			machineId,
			{ since: null, limit: 10 },
			NOW,
			(id) => id === RUNNING
		);
		const server = (id: string) => sessions?.find((found) => found.sessionId === id)?.server;
		// The server stopped before it could write how this one ended.
		expect(server(LOST)).toMatchObject({ ended: { kind: 'ended' } });
		expect(server(RUNNING)).toMatchObject({
			userName: 'Dave (shared by Ada)',
			ended: { kind: 'running' }
		});
	});
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveEventSchema, LIVE_EVENT } from '#lib/schemas/commands/approvals.ts';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import { addTestUser, CLIENT, NOW } from '#tests/helpers/people.ts';
import { openDatabase, type AppDatabase } from '../../database/connection.ts';
import { startSession } from '../auth/sessions.ts';
import { announceChange, followDatabase, followFiles } from './changes.ts';
import { liveStream } from './live-events.ts';

const cleanUp: (() => void)[] = [];

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
});

afterEach(() => {
	vi.runOnlyPendingTimers();
	vi.useRealTimers();
	for (const step of cleanUp.splice(0)) step();
});

/** Everything one signed-in person's console is told, as it comes. */
async function openConsole(database: AppDatabase, email: string, role: 'admin' | 'member') {
	const person = await addTestUser(database, { email, role, password: null });
	const { token } = startSession(database, person.id, false, CLIENT, NOW);
	const reader = liveStream(database, token, () => NOW).getReader();
	const heard: unknown[] = [];
	const read = async (): Promise<void> => {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) return;
			const text = new TextDecoder().decode(value);
			if (text.startsWith(`event: ${LIVE_EVENT}`)) {
				heard.push(liveEventSchema.parse(JSON.parse(text.split('data: ')[1] ?? '')));
			}
		}
	};
	void read();
	cleanUp.push(() => void reader.cancel());
	return heard;
}

describe('one word to every open console (SPEC-LIVE LV1, LV2)', () => {
	it('LV2: whatever writes, everybody hears it once, and nothing of what it was', async () => {
		const database = testDatabase();
		const admin = await openConsole(database, 'ada@example.com', 'admin');
		const member = await openConsole(database, 'mia@example.com', 'member');
		followDatabase(database);
		await vi.advanceTimersByTimeAsync(1_000);
		admin.length = 0;
		member.length = 0;
		database.$client.prepare("UPDATE users SET name = 'A' WHERE role = 'admin'").run();
		database.$client.prepare("UPDATE users SET name = 'B' WHERE role = 'admin'").run();
		await vi.advanceTimersByTimeAsync(200);
		expect(admin).toEqual([{ kind: 'changed' }]);
		expect(member).toEqual([{ kind: 'changed' }]);
	});

	it('LV1: what is only in memory is announced too, again and again', async () => {
		const heard = await openConsole(testDatabase(), 'ada@example.com', 'admin');
		await vi.advanceTimersByTimeAsync(0);
		heard.length = 0;
		announceChange();
		announceChange();
		await vi.advanceTimersByTimeAsync(200);
		announceChange();
		await vi.advanceTimersByTimeAsync(200);
		expect(heard).toHaveLength(2);
	});

	it('LV1: what is in files is announced when it reads differently, not before', async () => {
		const heard = await openConsole(testDatabase(), 'ada@example.com', 'admin');
		let copies = 'fine';
		followFiles('Looking at the copies', 1_000, () => ({ copies }));
		await vi.advanceTimersByTimeAsync(5_000);
		heard.length = 0;
		copies = 'failed';
		await vi.advanceTimersByTimeAsync(5_000);
		expect(heard).toEqual([{ kind: 'changed' }]);
	});

	it('LV1: a change by the server command, in another process, shows within seconds', async () => {
		const folder = mkdtempSync(join(tmpdir(), 'bmuster-changes-'));
		const server = openDatabase(join(folder, 'bmuster.db'));
		const command = openDatabase(join(folder, 'bmuster.db'));
		cleanUp.push(() => {
			server.$client.close();
			command.$client.close();
			rmSync(folder, { recursive: true, force: true });
		});
		const heard = await openConsole(server, 'ada@example.com', 'admin');
		followDatabase(server);
		await vi.advanceTimersByTimeAsync(5_000);
		heard.length = 0;
		await vi.advanceTimersByTimeAsync(5_000);
		expect(heard).toEqual([]);
		command.$client.prepare("UPDATE users SET name = 'C'").run();
		await vi.advanceTimersByTimeAsync(2_500);
		expect(heard).toEqual([{ kind: 'changed' }]);
	});
});

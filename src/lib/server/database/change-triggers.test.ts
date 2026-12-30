import { describe, expect, it, vi } from 'vitest';
import { enrolFakeAgent, testDatabase } from '#tests/helpers/fake-agent.ts';
import { addTestUser, NOW } from '#tests/helpers/people.ts';
import type { AuditKind } from '#lib/domain/activity/activity.ts';
import { recordAudit } from '../services/audit/audit.ts';
import { UNWATCHED_COLUMNS, UNWATCHED_TABLES, watchChanges } from './change-triggers.ts';

const names = (rows: { name: string }[]): string[] => rows.map(({ name }) => name);

function watched() {
	const database = testDatabase();
	const machineId = enrolFakeAgent(database, NOW).machineId;
	const changed = vi.fn();
	watchChanges(database, changed);
	return { database, client: database.$client, machineId, changed };
}

describe('the database reports its own changes (SPEC-LIVE LV1)', () => {
	it('LV1: every table is watched for all three kinds of change, or listed with a reason', () => {
		const { client } = watched();
		const tables = names(
			client
				.prepare<[], { name: string }>(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
				)
				.all()
		);
		const triggers = names(
			client
				.prepare<[], { name: string }>("SELECT name FROM temp.sqlite_master WHERE type = 'trigger'")
				.all()
		);
		expect(triggers.sort()).toEqual(
			tables
				.filter((table) => !(table in UNWATCHED_TABLES))
				.flatMap((table) =>
					['INSERT', 'UPDATE', 'DELETE'].map((event) => `changed_${table}_${event}`)
				)
				.sort()
		);
		// Nothing left out has been renamed or removed: it would be watched again without a word.
		for (const table of [...Object.keys(UNWATCHED_TABLES), ...Object.keys(UNWATCHED_COLUMNS)]) {
			expect(tables).toContain(table);
		}
		for (const [table, columns] of Object.entries(UNWATCHED_COLUMNS)) {
			const real = names(
				client
					.prepare<[string], { name: string }>('SELECT name FROM pragma_table_info(?)')
					.all(table)
			);
			for (const column of columns) {
				expect(real, table).toContain(column);
			}
		}
	});

	it('LV1: a row added, changed or removed is a change; the same value again is not', async () => {
		const { database, client, machineId, changed } = watched();
		await addTestUser(database, { email: 'ada@example.com', role: 'admin', password: null });
		expect(changed).toHaveBeenCalled();
		changed.mockClear();
		client.prepare('UPDATE machines SET name = ? WHERE id = ?').run('mint', machineId);
		expect(changed).toHaveBeenCalledOnce();
		client.prepare('UPDATE machines SET name = ? WHERE id = ?').run('mint', machineId);
		expect(changed).toHaveBeenCalledOnce();
		// From nothing to something counts too.
		client.prepare('UPDATE machines SET last_user_name = ? WHERE id = ?').run('ada', machineId);
		expect(changed).toHaveBeenCalledTimes(2);
		client.prepare('DELETE FROM users').run();
		expect(changed).toHaveBeenCalledTimes(3);
	});

	it('LV1: a check-in that only moves the time and the figures is not a change', () => {
		const { client, machineId, changed } = watched();
		client
			.prepare('UPDATE machines SET last_seen_at = ?, last_request_ms = ? WHERE id = ?')
			.run(NOW + 1, NOW + 1, machineId);
		expect(changed).not.toHaveBeenCalled();
	});

	it('LV1: Activity is a change, except for reading, or a page that reads would never rest', () => {
		const { database, changed } = watched();
		const write = (kind: AuditKind): void => {
			const entry = { actor: { kind: 'system' as const }, target: '', machineId: null, detail: {} };
			recordAudit(database, { ...entry, kind }, NOW);
		};
		write('server-logs-viewed');
		expect(changed).not.toHaveBeenCalled();
		write('sign-in-failed');
		expect(changed).toHaveBeenCalledOnce();
	});

	it('LV1: a drive is a change once it is a whole percent fuller, or its scan moved on', () => {
		const { client, machineId, changed } = watched();
		const report = (freeBytes: number, finishedAtMs: number): void => {
			const drives = JSON.stringify([
				{
					mount: '/',
					sizeBytes: 1_000,
					freeBytes,
					lastScan: { kind: 'complete', finishedAtMs },
					scanning: { kind: 'idle' }
				}
			]);
			client
				.prepare(
					`INSERT INTO machine_storage (machine_id, drives, reported_at, low_disk_alerted) VALUES (?, ?, ?, '[]')
					ON CONFLICT (machine_id) DO UPDATE SET drives = excluded.drives`
				)
				.run(machineId, drives, NOW);
		};
		report(505, 1);
		changed.mockClear();
		report(503, 1);
		expect(changed).not.toHaveBeenCalled();
		report(495, 1);
		expect(changed).toHaveBeenCalledOnce();
		report(495, 2);
		expect(changed).toHaveBeenCalledTimes(2);
	});

	it('LV1: a write that is undone leaves nothing behind', () => {
		const { database, client, machineId } = watched();
		expect(() => {
			database.transaction(() => {
				client.prepare('UPDATE machines SET name = ? WHERE id = ?').run('gone', machineId);
				throw new Error('undone');
			});
		}).toThrow('undone');
		expect(client.prepare('SELECT count(*) AS n FROM machines WHERE name = ?').get('gone')).toEqual(
			{ n: 0 }
		);
	});
});

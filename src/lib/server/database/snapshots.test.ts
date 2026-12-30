import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	backupHealth,
	delayUntilNext,
	pruneSnapshots,
	runSnapshot,
	snapshotFolderFor,
	snapshotName,
	writeSnapshot
} from './snapshots.ts';

const folders: string[] = [];

function scratchFolder(): string {
	const folder = mkdtempSync(join(tmpdir(), 'bmuster-snapshots-'));
	folders.push(folder);
	return folder;
}

afterEach(() => {
	for (const folder of folders.splice(0)) {
		rmSync(folder, { recursive: true, force: true });
	}
});

describe('database snapshots (SPEC-HOSTING H3)', () => {
	it('H3: are named by local date in backups/ beside the database', () => {
		expect(snapshotName(new Date(2026, 0, 5, 3, 0))).toBe('bmuster-2026-01-05.db');
		expect(snapshotFolderFor('/data/bmuster.db')).toBe('/data/backups');
	});

	it('H3: rotation keeps the newest and leaves other files alone', () => {
		const folder = scratchFolder();
		const names = [
			'bmuster-2026-10-30.db',
			'bmuster-2026-11-01.db',
			'bmuster-2026-10-31.db',
			'bmuster-2026-11-02.db',
			'notes.txt',
			'.bmuster-2026-11-03.db.partial'
		];
		for (const name of names) {
			writeFileSync(join(folder, name), '');
		}
		expect(pruneSnapshots(folder, 2)).toEqual(['bmuster-2026-10-30.db', 'bmuster-2026-10-31.db']);
		expect(readdirSync(folder).sort()).toEqual([
			'.bmuster-2026-11-03.db.partial',
			'bmuster-2026-11-01.db',
			'bmuster-2026-11-02.db',
			'notes.txt'
		]);
		expect(pruneSnapshots(folder, 14)).toEqual([]);
	});

	it('H3: writes a whole, readable copy under its final name only, then prunes', async () => {
		const folder = scratchFolder();
		const live = new Database(join(folder, 'bmuster.db'));
		live.pragma('journal_mode = WAL');
		live.exec("create table things (name text); insert into things values ('kept')");
		const backups = join(folder, 'backups');
		for (const old of ['bmuster-2026-11-01.db', 'bmuster-2026-11-02.db']) {
			await writeSnapshot(live, backups, 14, new Date(`${old.slice(8, 18)}T03:00:00`));
		}

		const result = await writeSnapshot(live, backups, 2, new Date('2026-11-07T03:00:00'));
		expect(result.path).toBe(join(backups, 'bmuster-2026-11-07.db'));
		expect(result.pruned).toEqual(['bmuster-2026-11-01.db']);
		expect(readdirSync(backups).sort()).toEqual(['bmuster-2026-11-02.db', 'bmuster-2026-11-07.db']);

		const copy = new Database(result.path, { readonly: true });
		expect(copy.prepare('select name from things').all()).toEqual([{ name: 'kept' }]);
		expect(copy.pragma('integrity_check', { simple: true })).toBe('ok');
		copy.close();
		live.close();
	});

	it('H3: a second snapshot on the same day replaces the first', async () => {
		const folder = scratchFolder();
		const live = new Database(join(folder, 'bmuster.db'));
		live.exec('create table things (name text)');
		const backups = join(folder, 'backups');
		await writeSnapshot(live, backups, 14, new Date('2026-11-07T03:00:00'));
		live.exec("insert into things values ('later')");
		await writeSnapshot(live, backups, 14, new Date('2026-11-07T15:00:00'));
		expect(readdirSync(backups)).toEqual(['bmuster-2026-11-07.db']);
		const copy = new Database(join(backups, 'bmuster-2026-11-07.db'), { readonly: true });
		expect(copy.prepare('select count(*) as n from things').get()).toEqual({ n: 1 });
		copy.close();
		live.close();
	});

	it('H3: the next run is later today, or tomorrow once the time has passed', () => {
		const morning = new Date(2026, 10, 7, 1, 30);
		expect(delayUntilNext(morning, 3, 0)).toBe(90 * 60_000);
		const afternoon = new Date(2026, 10, 7, 15, 0);
		expect(delayUntilNext(afternoon, 3, 0)).toBe(12 * 60 * 60_000);
		const exactly = new Date(2026, 10, 7, 3, 0);
		expect(delayUntilNext(exactly, 3, 0)).toBe(24 * 60 * 60_000);
	});
});

describe('whether the nightly copies are being made (SPEC-ADMIN-SAFETY part 4)', () => {
	const DAILY = { kind: 'daily', hour: 3, minute: 0, keep: 14 } as const;
	const NOW = new Date('2026-11-20T09:00:00Z');
	const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60_000);

	it('AS8: a copy from last night is fine; one over two days old is missing', () => {
		const data = scratchFolder();
		const backups = join(data, 'backups');
		mkdirSync(backups);
		const copy = join(backups, 'bmuster-2026-11-20.db');
		writeFileSync(copy, '');
		const health = () => backupHealth(join(data, 'bmuster.db'), DAILY, hoursAgo(9000), NOW);
		utimesSync(copy, hoursAgo(6), hoursAgo(6));
		expect(health()).toEqual({ kind: 'fine', newestIso: hoursAgo(6).toISOString() });
		utimesSync(copy, hoursAgo(50), hoursAgo(50));
		expect(health()).toEqual({
			kind: 'missing',
			newestIso: hoursAgo(50).toISOString(),
			folder: backups,
			time: '03:00'
		});
	});

	it('AS8: with no copy at all, a new server is fine and an older one is missing its copies', () => {
		const path = join(scratchFolder(), 'bmuster.db');
		expect(backupHealth(path, DAILY, hoursAgo(5), NOW)).toEqual({ kind: 'fine', newestIso: null });
		expect(backupHealth(path, DAILY, hoursAgo(60), NOW)).toMatchObject({
			kind: 'missing',
			newestIso: null
		});
		expect(backupHealth(path, { kind: 'off' }, hoursAgo(60), NOW)).toEqual({ kind: 'off' });
	});

	it('AS8: a failed copy gives its reason until a good one is made', async () => {
		const data = scratchFolder();
		const path = join(data, 'bmuster.db');
		const live = new Database(path);
		const backups = join(data, 'backups');
		// A file where the folder should be: every copy fails.
		writeFileSync(backups, '');
		const lines: string[] = [];
		const run = () => runSnapshot(live, backups, 14, NOW, (line) => lines.push(line));
		await run();
		expect(lines[0]).toContain('failed');
		expect(backupHealth(path, DAILY, NOW, NOW)).toMatchObject({
			kind: 'failed',
			atIso: NOW.toISOString(),
			reason: expect.stringMatching(/EEXIST|ENOTDIR/) as unknown
		});
		rmSync(backups);
		await run();
		expect(backupHealth(path, DAILY, NOW, new Date())).toMatchObject({ kind: 'fine' });
		live.close();
	});
});

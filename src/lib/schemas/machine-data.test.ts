import { describe, expect, it } from 'vitest';
import { agentSocketMessageSchema } from './agents/agent-protocol.ts';
import { controlMessageSchema, watchMessageSchema } from './desktop/viewer-messages.ts';
import { listingReplySchema } from './files/files.ts';
import { checkResultSchema } from './logs/checks.ts';
import { agentWalkSchema } from './session-files/session-files.ts';

/** What a machine or a viewer sends is checked before anything uses it (SPEC-ADMIN-SAFETY part 14). */

const NO_DATE = 8.64e15 + 1;

describe('AS22: a time that is no date', () => {
	it('AS22: is refused in log records and check results', () => {
		const batch = (at: number) => ({
			type: 'log-batch',
			instance: crypto.randomUUID(),
			records: [{ seq: 1, at, level: 'info', source: 'agent', target: 't', text: 'x' }]
		});
		const known = agentSocketMessageSchema.safeParse(batch(1));
		expect(known.error).toBeUndefined();
		expect(agentSocketMessageSchema.safeParse(batch(NO_DATE)).success).toBe(false);
		const check = { id: 'a', title: 'A', status: 'pass', detail: '', durationMs: 1 };
		expect(checkResultSchema.safeParse({ ...check, checkedAt: 1 }).error).toBeUndefined();
		expect(checkResultSchema.safeParse({ ...check, checkedAt: NO_DATE }).success).toBe(false);
	});

	it('AS22: reads as unknown on a file, so the folder still opens', () => {
		const entry = (modifiedMs: number) => ({
			name: 'a',
			kind: 'file',
			size: 1,
			modifiedMs,
			hidden: false,
			linkTarget: null
		});
		const listing = listingReplySchema.parse({
			path: '/',
			entries: [entry(NO_DATE), entry(-1000)],
			more: false
		});
		expect(listing.entries.map((row) => row.modifiedMs)).toEqual([null, -1000]);
	});
});

describe('AS27: names in a zip', () => {
	const walk = (path: string) =>
		agentWalkSchema.safeParse({
			entries: [{ path, size: 1, modifiedMs: 1 }],
			skipped: [],
			single: false
		});

	it.each(['../a', 'a/../../b', '/etc/passwd', 'a//b', './a', '..', ''])(
		'AS27: %j is refused',
		(path) => {
			expect(walk(path).success).toBe(false);
		}
	);

	it.each([
		['folder/file.txt', 'folder/file.txt'],
		['..\\..\\evil.exe', '.._.._evil.exe'],
		['C:/Windows/a', 'C_/Windows/a'],
		['new\nline', 'new_line'],
		['..notes/a..b', '..notes/a..b']
	])('AS27: %j is saved as %j', (path, saved) => {
		expect(walk(path).data?.entries[0]?.path).toBe(saved);
	});
});

describe('AS28: what a desktop viewer may send', () => {
	const HARMLESS = [
		{ type: 'keyframe' },
		{ type: 'ack', seq: 3 },
		{ type: 'select-display', display: 'all' },
		{ type: 'settings', quality: 'auto', scale: 'fit', maxFps: 15, autoStart: 'medium' },
		{ type: 'detail-view', generation: 1, region: null, zoom: 1 },
		{ type: 'disconnect' }
	];
	const CONTROL = [
		{ type: 'pointer', x: 0.5, y: 0.5, buttons: 1 },
		{ type: 'wheel', dx: 0, dy: 120, mode: 'pixel' },
		{ type: 'key', code: 'KeyA', key: 'a', down: true, altGr: false },
		{ type: 'text', text: 'a' },
		{ type: 'special', name: 'ctrl-alt-del' },
		{ type: 'release-all' },
		{ type: 'clipboard-push', text: 'a' },
		{ type: 'clipboard-pull' },
		{ type: 'clipboard-share', on: true },
		{ type: 'clipboard-sync', text: 'a' }
	];

	it('AS28: someone who watches cannot type, click, copy or paste', () => {
		for (const message of HARMLESS) {
			expect(watchMessageSchema.safeParse(message).error, message.type).toBeUndefined();
			expect(controlMessageSchema.safeParse(message).error, message.type).toBeUndefined();
		}
		for (const message of CONTROL) {
			expect(watchMessageSchema.safeParse(message).success, message.type).toBe(false);
			expect(controlMessageSchema.safeParse(message).error, message.type).toBeUndefined();
		}
	});

	it('AS28: an unknown message, a huge one and one that is no message are refused', () => {
		for (const message of [
			{ type: 'made-up' },
			{ type: 'text', text: 'a'.repeat(1024 * 1024 + 1) },
			{ type: 'pointer', x: '1', y: 2, buttons: 0 },
			null
		]) {
			expect(controlMessageSchema.safeParse(message).success).toBe(false);
		}
	});
});

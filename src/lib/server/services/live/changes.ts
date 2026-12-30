import type { AppDatabase } from '../../database/connection.ts';
import { watchChanges } from '../../database/change-triggers.ts';
import { repeat } from '../logs/repeat.ts';
import { publishLive } from './live-events.ts';

/**
 * One word to every open console that something people see has changed (SPEC-LIVE): each then
 * loads its page again, as the person looking at it. The event says nothing else, so it cannot
 * tell anyone of what they may not see. The database reports its own changes; `announceChange` is
 * for what is only in memory, such as a running session.
 */

/** Changes this close together are one: also what lets the write finish first. */
const TOGETHER_MS = 150;
/** How soon a change by `bmuster-server`, run beside this server, shows. */
const OTHER_PROCESS_MS = 2_000;

const WAITING_KEY = Symbol.for('bmuster.change-waiting');

export function announceChange(): void {
	if (Reflect.get(globalThis, WAITING_KEY) === true) {
		return;
	}
	Reflect.set(globalThis, WAITING_KEY, true);
	setTimeout(() => {
		Reflect.set(globalThis, WAITING_KEY, false);
		publishLive();
	}, TOGETHER_MS).unref();
}

/** Announces what is kept in files, such as the nightly copies, when it reads differently. */
export function followFiles(what: string, everyMs: number, read: () => unknown): void {
	let seen: string | undefined;
	repeat(what, everyMs, () => {
		const now = JSON.stringify(read());
		if (seen !== undefined && now !== seen) {
			announceChange();
		}
		seen = now;
	});
}

/** Start-up: follows the database, whoever writes to it. */
export function followDatabase(database: AppDatabase): void {
	watchChanges(database, announceChange);
	const version = (): unknown => database.$client.pragma('data_version', { simple: true });
	let seen = version();
	repeat('Looking for changes by another process', OTHER_PROCESS_MS, () => {
		const now = version();
		if (now !== seen) {
			seen = now;
			announceChange();
		}
	});
}

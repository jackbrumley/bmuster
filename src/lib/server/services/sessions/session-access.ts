import type { Permission } from '#lib/domain/access/access.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { asksFirstMessage, permissionsFor, useOf } from '../access/access.ts';
import { hasOpenSession } from '../auth/sessions.ts';
import { repeat } from '../logs/repeat.ts';
import { serverLog } from '../logs/server-log.ts';
import { isActiveMachine } from '../machines/machine-views.ts';
import { findUserById, toConsoleUser, mayAct, isPaused } from '../users/users.ts';
import type { Relay } from './relay.ts';
import type { SessionRecord } from './session-record.ts';

/**
 * Whether a running session is still allowed (SPEC-PHONE-SESSIONS part C): **security work**.
 * Access is checked when a session opens; this checks it again for as long as it runs, so taking
 * access away ends what is already open. At once after a change made on this server, and every 10
 * seconds whatever made it (the command line, a sign-in that ran out). It fails closed: a check
 * that throws ends the session. Share links' guests have their own sweep (`share-links.ts`).
 */

/** The permissions a session of this kind was opened under, besides `view`. */
function permissionsNeeded(record: SessionRecord): Permission[] {
	switch (record.kind) {
		case 'terminal':
			return ['terminal'];
		case 'files':
			return ['files'];
		case 'exec':
			return ['run-commands'];
		case 'desktop':
			return [record.mode === 'control' ? 'desktop-control' : 'desktop-view'];
		case 'session-files':
			// Files through the screen need both (SPEC-SESSION-FILES SF1).
			return ['files', 'desktop-control'];
	}
}

/**
 * Whether the person must still be signed in somewhere. Not for a command run or a file session:
 * an AI assistant's may belong to someone with no browser signed in, and every request on a file
 * session is checked on its own (SPEC-PHONE-SESSIONS part G). Files sent through a screen
 * (`session-files`) belong to a desktop someone is looking at, so they do need it.
 */
function needsConsoleSession(record: SessionRecord): boolean {
	switch (record.kind) {
		case 'exec':
		case 'files':
			return false;
		case 'terminal':
		case 'desktop':
		case 'session-files':
			return true;
	}
}

const NO_ACCESS = 'You no longer have access to this on the machine.';

/** Why the session is no longer allowed, in words for its viewer; undefined while it is. */
function refusal(database: AppDatabase, record: SessionRecord, now: number): string | undefined {
	const row = findUserById(database, record.userId);
	if (!mayAct(row)) {
		return isPaused(row)
			? 'Your account is paused until another admin has looked.'
			: 'Your account on this BMuster server is turned off.';
	}
	if (!isActiveMachine(database, record.machineId)) {
		return 'The machine was removed from BMuster.';
	}
	const grants = permissionsFor(database, toConsoleUser(row), record.machineId);
	// Seeing the machine never asks first; what the session does on it may.
	if (useOf(grants, ['view']) === 'missing') {
		return NO_ACCESS;
	}
	switch (useOf(grants, permissionsNeeded(record))) {
		case 'missing':
			return NO_ACCESS;
		case 'asks-first':
			return asksFirstMessage('this machine');
		case 'allowed':
			break;
	}
	if (needsConsoleSession(record) && !hasOpenSession(database, record.userId, now)) {
		return 'You are no longer signed in to BMuster.';
	}
	return undefined;
}

/** Checks one running session, and ends it if it is no longer allowed or cannot be checked. */
export function reviewSession(
	database: AppDatabase,
	relay: Relay,
	record: SessionRecord,
	now: number
): void {
	if (record.viewer.kind === 'guest') {
		return;
	}
	let refused: string | undefined;
	try {
		refused = refusal(database, record, now);
	} catch (caught) {
		serverLog(
			'error',
			'sessions',
			`Could not check access for session ${record.id}, so it ends: ${String(caught)}`,
			record.machineId
		);
		refused = 'BMuster could not check your access, so the session ended.';
	}
	if (refused === undefined) {
		return;
	}
	try {
		relay.end(record.id, 'permission-removed', refused);
	} catch (caught) {
		// Both sockets are closed by now; only recording the end can fail. The other sessions still get their check.
		serverLog(
			'error',
			'sessions',
			`Session ${record.id} ended, but its end was not recorded: ${String(caught)}`,
			record.machineId
		);
	}
}

/** Checks every running session: after a change to a person, group, rule or machine, or a sign-out. */
export function reviewAllSessions(database: AppDatabase, relay: Relay, now: number): void {
	for (const record of relay.runningRecords()) {
		reviewSession(database, relay, record, now);
	}
}

/** How often the backstop looks. */
const REVIEW_EVERY_MS = 10_000;

/** Starts the backstop; the server runs it for as long as it runs. */
export function scheduleSessionReviews(database: AppDatabase, relay: Relay): void {
	repeat('Checking who may keep a session', REVIEW_EVERY_MS, () => {
		reviewAllSessions(database, relay, Date.now());
	});
}

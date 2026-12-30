import type { Grant, Permission } from '#lib/domain/access/access.ts';
import { shellsFor, type OsFamily } from '#lib/domain/machines/machine.ts';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import type {
	BrowserTicketReply,
	OpenSessionReply,
	OpenSessionRequest
} from '#lib/schemas/sessions/sessions.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { asksFirstMessage, permissionsFor, useOf } from '../access/access.ts';
import { isAgentConnected, sendToAgent } from '../agents/live-agents.ts';
import { unreachableMessage } from '../agents/presence.ts';
import { serverKey } from '../agents/server-keys.ts';
import { activeMachineBasics } from '../machines/machine-views.ts';
import { openingRefusal, type ConsoleCaller, type RecheckRefused } from '../auth/recheck.ts';
import { pauseIfTooManyMachines } from '../risk/risk.ts';
import { watchTerminal } from '../risk/terminal-watch.ts';
import { getSetting } from '../settings/settings.ts';
import type { Relay } from './relay.ts';
import type { SessionRecord } from './session-record.ts';
import { reviewSession } from './session-access.ts';
import {
	auditDesktopClipboard,
	auditSessionEnded,
	auditSessionOpened,
	auditSharedClipboard
} from './session-audit.ts';
import { signTicket, TICKET_LIFETIME_MS, type TicketPurpose } from './session-ticket.ts';

/**
 * Starting sessions (SPEC-SESSIONS T2, T3, T7; SPEC-DESKTOP R2, R3). The server checks access
 * here; the agent checks the signed ticket again (AGENTS.md §11, check twice).
 */

/** Running sessions one person may have open at once, across machines. */
export const MAX_SESSIONS_PER_PERSON = 10;

export type StartResult =
	| { kind: 'opened'; reply: OpenSessionReply }
	| { kind: 'refused'; status: 400 | 403 | 404 | 409 | 503; message: string };

/** A console user's: they may first have to prove who they are (SPEC-RECHECK A2). */
type OpenSessionResult = StartResult | RecheckRefused;

type TerminalRequest = Extract<OpenSessionRequest, { kind: 'terminal' }>;
type DesktopRequest = Extract<OpenSessionRequest, { kind: 'desktop' }>;

/** What the ticket carries besides the session, machine and person. */
export type SessionTerms = { permissions: string[]; purpose: TicketPurpose };

/**
 * The checks every session kind starts with: the machine is visible, online, and the person has
 * room. `leaving` is how many of their sessions end to make way for the new one.
 */
function checkMachine(
	database: AppDatabase,
	relay: Relay,
	user: ConsoleUser,
	machineId: string,
	leaving: number
):
	| { kind: 'ok'; grants: Grant[]; machine: { name: string; osFamily: OsFamily } }
	| Extract<StartResult, { kind: 'refused' }> {
	const grants = permissionsFor(database, user, machineId);
	const machine = activeMachineBasics(database, machineId);
	if (machine === undefined || !grants.some((grant) => grant.permission === 'view')) {
		return { kind: 'refused', status: 404, message: 'No machine with this id.' };
	}
	if (!isAgentConnected(machineId)) {
		return {
			kind: 'refused',
			status: 503,
			message: unreachableMessage(database, machineId, Date.now())
		};
	}
	if (relay.countFor(user.id) - leaving >= MAX_SESSIONS_PER_PERSON) {
		return {
			kind: 'refused',
			status: 409,
			message: `You already have ${MAX_SESSIONS_PER_PERSON} sessions open. End one first.`
		};
	}
	return { kind: 'ok', grants, machine };
}

/**
 * Signs the ticket, starts the relay's session, audits it and asks the agent. Share links'
 * guest sessions start here too (SPEC-SHARE-LINKS), with the link's own terms.
 */
export function startSession(
	database: AppDatabase,
	relay: Relay,
	secretsKey: Buffer,
	record: SessionRecord,
	machineName: string,
	terms: SessionTerms,
	now: number
): StartResult {
	const key = serverKey(database, secretsKey, now);
	const signed = signTicket(
		{
			sessionId: record.id,
			machineId: record.machineId,
			user: { id: record.userId, name: record.userName },
			permissions: terms.permissions,
			runAs: { kind: 'admin' },
			issuedAtMs: now,
			expiresAtMs: now + TICKET_LIFETIME_MS,
			purpose: terms.purpose
		},
		key.privateKey
	);
	relay.start(
		record,
		(ended) => {
			auditSessionEnded(database, ended, machineName);
			auditSharedClipboard(database, ended, machineName);
		},
		(transfer) => {
			auditDesktopClipboard(database, record, machineName, transfer);
		}
	);
	auditSessionOpened(database, record, machineName);
	if (!sendToAgent(record.machineId, { type: 'session-open', ...signed })) {
		relay.end(record.id, 'agent-lost', 'This machine is offline.');
		return { kind: 'refused', status: 503, message: 'This machine is offline.' };
	}
	const browserTicket = relay.issueBrowserTicket(record.id, record.userId);
	if (browserTicket === undefined) {
		throw new Error(`Session ${record.id} ended before its first browser ticket`);
	}
	if (record.viewer.kind === 'user') {
		pauseIfTooManyMachines(database, record.userId, record.ip, now);
	}
	return { kind: 'opened', reply: { sessionId: record.id, browserTicket } };
}

export function openTerminalSession(
	database: AppDatabase,
	relay: Relay,
	secretsKey: Buffer,
	caller: ConsoleCaller,
	machineId: string,
	request: TerminalRequest,
	ip: string,
	now: number
): OpenSessionResult {
	const { user } = caller;
	const checked = checkMachine(database, relay, user, machineId, 0);
	if (checked.kind === 'refused') {
		return checked;
	}
	const { grants, machine } = checked;
	switch (useOf(grants, ['terminal'])) {
		case 'missing':
			return {
				kind: 'refused',
				status: 403,
				message: "You don't have permission to open a terminal on this machine."
			};
		case 'asks-first':
			return { kind: 'refused', status: 409, message: asksFirstMessage('this machine') };
		case 'allowed':
			break;
	}
	if (!shellsFor(machine.osFamily).some((shell) => shell.id === request.shell)) {
		return {
			kind: 'refused',
			status: 400,
			message: `${request.shell} is not offered on this machine.`
		};
	}
	const stale = openingRefusal(database, caller, now);
	if (stale !== undefined) {
		return stale;
	}
	const record: SessionRecord = {
		id: crypto.randomUUID(),
		machineId,
		userId: user.id,
		userName: user.name,
		viewer: { kind: 'user' },
		kind: 'terminal',
		shell: request.shell,
		ip,
		openedAt: now
	};
	const opened = startSession(
		database,
		relay,
		secretsKey,
		record,
		machine.name,
		{
			permissions: grants.map((grant) => grant.permission),
			purpose: { kind: 'terminal', shell: request.shell, cols: request.cols, rows: request.rows }
		},
		now
	);
	relay.watch(record.id, watchTerminal(database, record, machine));
	return opened;
}

/**
 * Opens a desktop (SPEC-DESKTOP R2, R3, R12): `desktop-view` watches,
 * `desktop-control` controls, and a person who may control can still ask
 * to only watch. The ticket names exactly the desktop permissions this
 * session has. Sessions that would ask the person at the screen first are
 * refused until the consent prompt is built (phase 5), never connected
 * without asking. The person's other desktops on this machine that no
 * browser is connected to end first, so held ones never use up the
 * machine's four (SPEC-PHONE-SESSIONS A2).
 */
export function openDesktopSession(
	database: AppDatabase,
	relay: Relay,
	secretsKey: Buffer,
	caller: ConsoleCaller,
	machineId: string,
	request: DesktopRequest,
	ip: string,
	now: number
): OpenSessionResult {
	const { user } = caller;
	const left = relay.browserlessDesktops(user.id, machineId);
	const checked = checkMachine(database, relay, user, machineId, left.length);
	if (checked.kind === 'refused') {
		return checked;
	}
	const { grants, machine } = checked;
	const needed: Permission = request.mode === 'control' ? 'desktop-control' : 'desktop-view';
	const grant = grants.find((candidate) => candidate.permission === needed);
	if (grant === undefined) {
		return {
			kind: 'refused',
			status: 403,
			message:
				request.mode === 'control'
					? "You don't have permission to control this machine's screen."
					: "You don't have permission to watch this machine's screen."
		};
	}
	if (useOf(grants, [needed]) === 'asks-first') {
		return { kind: 'refused', status: 409, message: asksFirstMessage('this machine') };
	}
	const stale = openingRefusal(database, caller, now);
	if (stale !== undefined) {
		return stale;
	}
	for (const sessionId of left) {
		relay.end(sessionId, 'closed', 'You opened this screen again, so the earlier session ended.');
	}
	const record: SessionRecord = {
		id: crypto.randomUUID(),
		machineId,
		userId: user.id,
		userName: user.name,
		viewer: { kind: 'user' },
		kind: 'desktop',
		mode: request.mode,
		ip,
		openedAt: now
	};
	return startSession(
		database,
		relay,
		secretsKey,
		record,
		machine.name,
		{
			// A control session with `files` names it too: files through the screen (SPEC-SESSION-FILES 3.4).
			permissions:
				request.mode === 'control'
					? [
							'desktop-view',
							'desktop-control',
							...(grants.some((held) => held.permission === 'files') ? ['files'] : [])
						]
					: ['desktop-view'],
			purpose: {
				kind: 'desktop',
				consent: grant.consent,
				notice: getSetting(database, 'connectedNotice')
			}
		},
		now
	);
}

/**
 * A fresh browser ticket for this person's own running session (a reload reattaches), after the
 * same check a running session gets (SPEC-PHONE-SESSIONS C5).
 */
export function browserTicketFor(
	database: AppDatabase,
	relay: Relay,
	user: ConsoleUser,
	sessionId: string,
	now: number
): BrowserTicketReply {
	const record = relay.runningRecord(sessionId);
	if (record?.userId === user.id) {
		reviewSession(database, relay, record, now);
	}
	const browserTicket = relay.issueBrowserTicket(sessionId, user.id);
	if (browserTicket !== undefined) {
		return { kind: 'issued', browserTicket };
	}
	const ended = relay.endedSession(sessionId);
	return {
		kind: 'ended',
		message: ended?.userId === user.id ? ended.message : 'This session has ended.'
	};
}

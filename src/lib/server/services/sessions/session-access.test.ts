import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Consent, Permission } from '#lib/domain/access/access.ts';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import { done, grantAccess } from '#tests/helpers/access.ts';
import { enrolFakeAgent, testDatabase } from '#tests/helpers/fake-agent.ts';
import { changedBy, addTestUser, CLIENT, NOW, PASSWORD } from '#tests/helpers/people.ts';
import { setGroupMembers } from '../access/groups.ts';
import { deleteRule, updateRule } from '../access/rules.ts';
import { listAudit } from '../audit/audit.ts';
import { resetAdminPassword } from '../auth/admin-reset.ts';
import { SESSION_IDLE_MS, signOut, signOutOtherSessions, startSession } from '../auth/sessions.ts';
import { serverLog } from '../logs/server-log.ts';
import { removeMachine } from '../machines/machine-views.ts';
import { disableUser, setRole, toConsoleUser } from '../users/users.ts';
import { setPassword } from '../users/member-password.ts';
import { createRelay, RELAY_LIMITS } from './relay.ts';
import { reviewAllSessions, scheduleSessionReviews } from './session-access.ts';
import { auditSessionEnded } from './session-audit.ts';
import type { SessionRecord } from './session-record.ts';
import { browserTicketFor } from './sessions.ts';

vi.mock('../logs/server-log.ts', () => ({ serverLog: vi.fn() }));

afterEach(() => {
	vi.useRealTimers();
});

type Kind =
	| { kind: 'terminal'; shell: 'bash' }
	| { kind: 'files' }
	| { kind: 'exec'; shell: 'bash'; runId: string }
	| { kind: 'desktop'; mode: 'control' | 'watch' }
	| { kind: 'session-files'; desktopSessionId: string };

const TERMINAL: Kind = { kind: 'terminal', shell: 'bash' };
const FILES: Kind = { kind: 'files' };
const EXEC: Kind = { kind: 'exec', shell: 'bash', runId: 'run-1' };
const CONTROL: Kind = { kind: 'desktop', mode: 'control' };
const WATCH: Kind = { kind: 'desktop', mode: 'watch' };
const SESSION_FILES: Kind = { kind: 'session-files', desktopSessionId: 'desktop-1' };
const EVERY_KIND = [TERMINAL, FILES, EXEC, CONTROL, WATCH, SESSION_FILES];

const ALL: Permission[] = [
	'view',
	'terminal',
	'desktop-view',
	'desktop-control',
	'files',
	'run-commands'
];

/** An admin and a member, both signed in; the member's one rule gives everything on the machine. */
async function setUp() {
	const database = testDatabase();
	const person = async (email: string, role: 'admin' | 'member') =>
		toConsoleUser(await addTestUser(database, { email, role, password: PASSWORD }));
	const ada = await person('ada@example.com', 'admin');
	const pat = await person('pat@example.com', 'member');
	const machineId = enrolFakeAgent(database, NOW).machineId;
	const relay = createRelay(RELAY_LIMITS);
	const groups = grantAccess(database, {
		adminId: ada.id,
		name: 'Helpdesk',
		memberIds: [pat.id],
		machineIds: [machineId],
		permissions: ALL,
		consent: 'unattended'
	});
	startSession(database, ada.id, false, CLIENT, NOW);
	const { token } = startSession(database, pat.id, false, CLIENT, NOW);

	/** A running session as its service starts it, ended ones audited like any other. */
	const open = (user: ConsoleUser, kind: Kind): string => {
		const record: SessionRecord = {
			id: crypto.randomUUID(),
			machineId,
			userId: user.id,
			userName: user.name,
			viewer: { kind: 'user' },
			ip: CLIENT.ip,
			openedAt: NOW,
			...kind
		};
		relay.start(
			record,
			(ended) => {
				auditSessionEnded(database, ended, 'Test machine');
			},
			() => undefined
		);
		return record.id;
	};
	const setRule = (permissions: Permission[], consent: Consent) =>
		done(
			updateRule(
				database,
				ada.id,
				groups.ruleId,
				{
					userGroupId: groups.userGroupId,
					machineGroupId: groups.machineGroupId,
					permissions,
					consent
				},
				NOW
			)
		);
	/** The kinds of these sessions still running after a review. */
	const kept = (sessions: string[], now = NOW): string[] => {
		reviewAllSessions(database, relay, now);
		return sessions.flatMap((id) => {
			const record = relay.runningRecord(id);
			if (record === undefined) return [];
			return [record.kind === 'desktop' ? record.mode : record.kind];
		});
	};
	return { database, ada, pat, machineId, relay, groups, token, open, setRule, kept };
}

const EVERY_NAME = ['terminal', 'files', 'exec', 'control', 'watch', 'session-files'];

describe('access taken away ends live sessions (SPEC-PHONE-SESSIONS part C)', () => {
	it('PS8: leaves every session of someone who still has access alone', async () => {
		const { ada, pat, open, kept } = await setUp();
		expect(kept(EVERY_KIND.map((kind) => open(pat, kind)))).toEqual(EVERY_NAME);
		expect(kept(EVERY_KIND.map((kind) => open(ada, kind)))).toEqual(EVERY_NAME);
	});

	it('PS8: disabling someone ends all of theirs, commands too, and nobody else’s', async () => {
		const { database, ada, pat, relay, open, kept } = await setUp();
		const theirs = EVERY_KIND.map((kind) => open(pat, kind));
		const others = open(ada, CONTROL);
		disableUser(database, changedBy(ada.id), pat.id, NOW);
		expect(kept(theirs)).toEqual([]);
		expect(relay.isRunning(others)).toBe(true);
		expect(relay.endedSession(theirs[0] ?? '')?.reason).toBe('permission-removed');
		const audited = listAudit(database, 50).filter((entry) => entry.kind === 'session-ended');
		expect(audited).toHaveLength(EVERY_KIND.length);
		expect(audited[0]).toMatchObject({
			actorUserId: pat.id,
			detail: { ended: 'The permission was removed' }
		});
	});

	it('PS8: an admin made a member keeps only what their rules give', async () => {
		const { database, ada, pat, groups, open, setRule, kept } = await setUp();
		const kim = toConsoleUser(
			await addTestUser(database, { email: 'kim@example.com', role: 'admin', password: null })
		);
		startSession(database, kim.id, false, CLIENT, NOW);
		const theirs = EVERY_KIND.map((kind) => open(kim, kind));
		setRule(['view', 'terminal'], 'unattended');
		setRole(database, changedBy(ada.id), kim.id, 'member', NOW);
		setGroupMembers(database, 'user', ada.id, groups.userGroupId, [pat.id, kim.id], NOW);
		expect(kept(theirs)).toEqual(['terminal']);
	});

	it.each<{ left: Permission[]; running: string[] }>([
		{ left: ['view'], running: [] },
		{ left: ['view', 'terminal'], running: ['terminal'] },
		{ left: ['view', 'desktop-view'], running: ['watch'] },
		{ left: ['view', 'desktop-view', 'desktop-control'], running: ['control', 'watch'] },
		{ left: ['view', 'files'], running: ['files'] },
		{ left: ['view', 'run-commands'], running: ['exec'] },
		{
			left: ['view', 'desktop-view', 'desktop-control', 'files'],
			running: ['files', 'control', 'watch', 'session-files']
		}
	])('PS8: a rule changed to $left keeps $running', async ({ left, running }) => {
		const { pat, open, setRule, kept } = await setUp();
		const theirs = EVERY_KIND.map((kind) => open(pat, kind));
		setRule(left, 'unattended');
		expect(kept(theirs)).toEqual(running);
	});

	it('RC7: a rule changed to ask first ends every kind, which would now be refused', async () => {
		const { ada, pat, open, setRule, kept } = await setUp();
		const theirs = EVERY_KIND.map((kind) => open(pat, kind));
		setRule(ALL, 'ask');
		expect(kept(theirs)).toEqual([]);
		expect(kept(EVERY_KIND.map((kind) => open(ada, kind)))).toEqual(EVERY_NAME);
	});

	it.each<{ unattended: Permission[]; running: string[] }>([
		{ unattended: ['view', 'terminal'], running: ['terminal'] },
		{ unattended: ['view', 'files'], running: ['files'] },
		{ unattended: ['view', 'run-commands'], running: ['exec'] },
		{ unattended: ['view', 'desktop-view'], running: ['watch'] },
		{ unattended: ['view', 'desktop-view', 'desktop-control'], running: ['control', 'watch'] },
		{
			unattended: ['view', 'desktop-view', 'desktop-control', 'files'],
			running: ['files', 'control', 'watch', 'session-files']
		}
	])(
		'RC7: beside a rule that asks first, $unattended from another keeps $running',
		async ({ unattended, running }) => {
			const { database, ada, pat, machineId, open, setRule, kept } = await setUp();
			const theirs = EVERY_KIND.map((kind) => open(pat, kind));
			setRule(ALL, 'ask');
			grantAccess(database, {
				adminId: ada.id,
				name: 'Unattended',
				memberIds: [pat.id],
				machineIds: [machineId],
				permissions: unattended,
				consent: 'unattended'
			});
			expect(kept(theirs)).toEqual(running);
		}
	);

	it('PS8: a deleted rule, and leaving a user or machine group, each end them', async () => {
		for (const change of ['rule', 'user', 'machine'] as const) {
			const { database, ada, pat, groups, open, kept } = await setUp();
			const theirs = EVERY_KIND.map((kind) => open(pat, kind));
			switch (change) {
				case 'rule':
					deleteRule(database, ada.id, groups.ruleId, NOW);
					break;
				case 'user':
					setGroupMembers(database, 'user', ada.id, groups.userGroupId, [], NOW);
					break;
				case 'machine':
					setGroupMembers(database, 'machine', ada.id, groups.machineGroupId, [], NOW);
					break;
			}
			expect(kept(theirs), change).toEqual([]);
		}
	});

	it('PS8: removing the machine ends everyone’s sessions on it, admins’ too', async () => {
		const { database, ada, pat, machineId, open, kept } = await setUp();
		const running = [...EVERY_KIND.map((kind) => open(ada, kind)), open(pat, CONTROL)];
		removeMachine(database, machineId, ada.id, NOW);
		expect(kept(running)).toEqual([]);
	});

	it('PS8: losing the last console session ends all but command runs and file sessions', async () => {
		const { database, pat, token, open, kept } = await setUp();
		const theirs = EVERY_KIND.map((kind) => open(pat, kind));
		const phone = startSession(database, pat.id, true, CLIENT, NOW).token;
		signOutOtherSessions(database, phone, pat, NOW);
		expect(kept(theirs)).toEqual(EVERY_NAME);
		signOut(database, token, pat.id, pat.email, NOW);
		expect(kept(theirs)).toEqual(EVERY_NAME);
		signOut(database, phone, pat.id, pat.email, NOW);
		expect(kept(theirs)).toEqual(['files', 'exec']);
	});

	it('PS22: a file session outlives the last console session, and still ends when access goes', async () => {
		for (const change of ['permission', 'disabled', 'machine'] as const) {
			const { database, ada, pat, token, machineId, open, setRule, kept } = await setUp();
			const session = [open(pat, FILES)];
			signOut(database, token, pat.id, pat.email, NOW);
			expect(kept(session)).toEqual(['files']);
			switch (change) {
				case 'permission':
					setRule(['view', 'terminal'], 'unattended');
					break;
				case 'disabled':
					disableUser(database, changedBy(ada.id), pat.id, NOW);
					break;
				case 'machine':
					removeMachine(database, machineId, ada.id, NOW);
					break;
			}
			expect(kept(session), change).toEqual([]);
		}
	});

	it('PS22: files sent through a screen still need the console session', async () => {
		const { database, pat, token, open, kept } = await setUp();
		const session = [open(pat, SESSION_FILES)];
		signOut(database, token, pat.id, pat.email, NOW);
		expect(kept(session)).toEqual([]);
	});

	it('PS8: a password reset, by an admin or on the command line, ends them', async () => {
		const { database, ada, pat, open, kept } = await setUp();
		const pats = open(pat, CONTROL);
		const adas = open(ada, CONTROL);
		await setPassword(database, changedBy(ada.id), pat.id, 'a brand new password', NOW);
		expect(kept([pats, adas])).toEqual(['control']);
		await resetAdminPassword(database, ada.email, NOW);
		expect(kept([adas])).toEqual([]);
	});

	it('PS8: a console session that ran out is not one left', async () => {
		const { pat, open, kept } = await setUp();
		const theirs = [open(pat, TERMINAL)];
		expect(kept(theirs, NOW + SESSION_IDLE_MS - 1)).toEqual(['terminal']);
		expect(kept(theirs, NOW + SESSION_IDLE_MS)).toEqual([]);
	});

	it('PS8: a share link’s guest is left to the share links’ own sweep', async () => {
		const { machineId, relay, kept } = await setUp();
		const record: SessionRecord = {
			id: 'guest-1',
			machineId,
			userId: 'link-1',
			userName: 'Alex',
			viewer: {
				kind: 'guest',
				shareLinkId: 'link-1',
				sharedBy: { id: 'user-1', name: 'Ada' },
				identity: { name: 'Alex', company: '' },
				userAgent: 'Vitest'
			},
			kind: 'desktop',
			mode: 'watch',
			ip: CLIENT.ip,
			openedAt: NOW
		};
		relay.start(
			record,
			() => undefined,
			() => undefined
		);
		expect(kept(['guest-1'])).toEqual(['watch']);
	});

	it('PS8: the backstop looks every 10 seconds, whatever made the change', async () => {
		vi.useFakeTimers({ now: NOW });
		const { database, ada, pat, relay, open } = await setUp();
		scheduleSessionReviews(database, relay);
		const session = open(pat, CONTROL);
		relay.attachAgent(session, relay.runningRecord(session)?.machineId ?? '', {
			sendText: () => undefined,
			sendBytes: () => undefined,
			pause: () => undefined,
			resume: () => undefined,
			close: () => undefined
		});
		vi.advanceTimersByTime(10_000);
		expect(relay.isRunning(session)).toBe(true);
		disableUser(database, changedBy(ada.id), pat.id, Date.now());
		vi.advanceTimersByTime(10_000);
		expect(relay.isRunning(session)).toBe(false);
	});
});

describe('the check fails closed (SPEC-PHONE-SESSIONS C4, C5)', () => {
	it('PS9: a check that throws ends every session it was for, and is logged', async () => {
		const { database, ada, pat, relay, open } = await setUp();
		const running = [open(pat, CONTROL), open(ada, TERMINAL), open(pat, EXEC)];
		database.$client.close();
		reviewAllSessions(database, relay, NOW);
		for (const id of running) {
			expect(relay.isRunning(id)).toBe(false);
			expect(relay.endedSession(id)?.reason).toBe('permission-removed');
		}
		expect(vi.mocked(serverLog)).toHaveBeenCalledWith(
			'error',
			'sessions',
			expect.stringContaining(running[0] ?? ''),
			expect.any(String)
		);
	});

	it('PS9: a browser ticket is refused to someone without access, and the session ends', async () => {
		const { database, pat, relay, open, setRule } = await setUp();
		const session = open(pat, CONTROL);
		expect(browserTicketFor(database, relay, pat, session, NOW).kind).toBe('issued');
		setRule(['view', 'desktop-view'], 'unattended');
		expect(browserTicketFor(database, relay, pat, session, NOW)).toEqual({
			kind: 'ended',
			message: 'You no longer have access to this on the machine.'
		});
		expect(relay.isRunning(session)).toBe(false);
	});

	it('PS9: a browser ticket is refused when the check throws', async () => {
		const { database, pat, relay, open } = await setUp();
		const session = open(pat, CONTROL);
		database.$client.close();
		expect(browserTicketFor(database, relay, pat, session, NOW).kind).toBe('ended');
		expect(relay.isRunning(session)).toBe(false);
	});

	it('PS9: asking for a ticket to someone else’s session neither checks nor ends it', async () => {
		const { database, ada, pat, relay, open } = await setUp();
		const session = open(pat, CONTROL);
		disableUser(database, changedBy(ada.id), pat.id, NOW);
		expect(browserTicketFor(database, relay, ada, session, NOW)).toEqual({
			kind: 'ended',
			message: 'This session has ended.'
		});
		expect(relay.isRunning(session)).toBe(true);
	});
});

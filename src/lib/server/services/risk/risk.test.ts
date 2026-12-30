import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConsoleRole, ConsoleUser } from '#lib/domain/users/user.ts';
import {
	agentAttaches,
	agentFinishes,
	connect,
	disconnectAgents
} from '#tests/helpers/assistant-runs.ts';
import { disconnectFakeAgents, fakeAgent, setUpFiles } from '#tests/helpers/files-agent.ts';
import { SECRETS_KEY } from '#tests/helpers/email.ts';
import { enrolFakeAgent, testDatabase } from '#tests/helpers/fake-agent.ts';
import { addTestUser, CLIENT, NOW, PASSWORD, signedIn } from '#tests/helpers/people.ts';
import type { AppDatabase } from '../../database/connection.ts';
import {
	auditEntries,
	commandRuns,
	consoleSessions,
	heldFileActions,
	machines,
	riskEvents,
	riskRules,
	knownDevices
} from '../../database/schema.ts';
import { startSession } from '../auth/sessions.ts';
import { approvalsNav } from '../commands/approvers.ts';
import { createCommandRunner } from '../commands/command-runner.ts';
import { startRun, type CommandContext } from '../commands/commands.ts';
import { findRun } from '../commands/command-runs.ts';
import { approvePending, denyPending } from '../commands/held-runs.ts';
import { originOf } from '../commands/run-views.ts';
import { stopEverythingOf } from '../commands/stop-person.ts';
import { beginUpload, deleteEntries } from '../sessions/files.ts';
import { downloadFile } from '../sessions/files-download.ts';
import { createRelay, RELAY_LIMITS } from '../sessions/relay.ts';
import { updateSettingAsSystem } from '../settings/settings.ts';
import { resumeAccount } from '../users/account-pause.ts';
import { findUserById, isPaused, toConsoleUser } from '../users/users.ts';
import {
	approveFileAction,
	cancelFileActionsOf,
	denyFileAction,
	expireFileActions,
	fileActionView,
	settledFileAction
} from './decide-file-action.ts';
import { pendingFileActionsFor } from './held-files.ts';
import { addRiskRule, changeRiskRule, removeRiskRule, riskRulesView } from './manage-rules.ts';
import { checkCommand, pauseIfTooManyMachines } from './risk.ts';
import { ruleText } from './risk-rules.ts';
import { watchTerminal } from './terminal-watch.ts';

const SECRET_COMMAND = 'cat /etc/shadow';
const MINUTE = 60_000;

afterEach(() => {
	disconnectAgents();
	disconnectFakeAgents();
	vi.restoreAllMocks();
});

const mode = (database: AppDatabase, value: 'off' | 'watch' | 'on') => {
	updateSettingAsSystem(database, 'riskyActions', value, 'test', NOW);
};

async function setUp(admins = 2) {
	const database = testDatabase();
	const person = async (email: string, role: ConsoleRole) =>
		toConsoleUser(await addTestUser(database, { email, role, password: PASSWORD }));
	const ada = await person('ada@example.com', 'admin');
	const bob = await person('bob@example.com', admins > 1 ? 'admin' : 'member');
	const machineId = enrolFakeAgent(database, NOW).machineId;
	database
		.update(machines)
		.set({ name: 'mint', agentVersion: '0.4.26' })
		.where(eq(machines.id, machineId))
		.run();
	const tickets = connect(machineId);
	const relay = createRelay(RELAY_LIMITS);
	const clock = { now: NOW + MINUTE };
	const runner = createCommandRunner({
		database,
		relay,
		secretsKey: SECRETS_KEY,
		clock: () => clock.now
	});
	mode(database, 'on');
	const context = (user: ConsoleUser): CommandContext => ({
		database,
		runner,
		secretsKey: SECRETS_KEY,
		user,
		sessionToken: startSession(database, user.id, false, CLIENT, clock.now).token,
		ip: '192.0.2.7',
		now: clock.now
	});
	const run = async (user: ConsoleUser, command: string) => {
		const result = await startRun(context(user), {
			machineIds: [machineId],
			scripts: [{ osFamily: 'linux', shell: 'bash', command }],
			timeoutMs: 60_000,
			confirmCount: 1,
			recheck: { kind: 'none' },
			rerunOf: null
		});
		if (result.kind !== 'started') throw new Error(JSON.stringify(result));
		return result.runId;
	};
	const approval = (command: string) => ({
		command,
		timeoutMs: 60_000,
		confirmCount: 1,
		recheck: { kind: 'none' as const }
	});
	const statusOf = (runId: string) =>
		database.select().from(commandRuns).where(eq(commandRuns.id, runId)).get()?.status;
	return {
		database,
		ada,
		bob,
		machineId,
		tickets,
		relay,
		runner,
		clock,
		context,
		run,
		approval,
		statusOf
	};
}

/** Everything the risk tables and Activity hold, as text. */
const recorded = (database: AppDatabase): string =>
	JSON.stringify([
		database.select().from(riskEvents).all(),
		database
			.select()
			.from(auditEntries)
			.all()
			.filter((entry) => entry.kind.startsWith('risky-action')),
		database.select().from(heldFileActions).all()
	]);

describe('holding a command (SPEC-RISKY-ACTIONS)', () => {
	it('RA2, RA3: a risky command reaches no machine until another admin approves it, then runs as who asked', async () => {
		const { database, ada, bob, tickets, relay, context, run, approval, statusOf } = await setUp();
		const runId = await run(ada, SECRET_COMMAND);
		expect(statusOf(runId)).toBe('pending-approval');
		expect(tickets).toEqual([]);
		expect(approvalsNav(database, ada)).toMatchObject({ kind: 'shown', pending: 0 });
		expect(approvalsNav(database, bob)).toMatchObject({ kind: 'shown', pending: 1 });

		expect(await approvePending(context(ada), runId, approval(SECRET_COMMAND))).toMatchObject({
			kind: 'refused',
			status: 404
		});
		expect(tickets).toEqual([]);
		expect(await approvePending(context(bob), runId, approval(SECRET_COMMAND))).toEqual({
			kind: 'approved',
			runId
		});
		const [ticket] = tickets;
		if (ticket === undefined) throw new Error('nothing was sent');
		expect(ticket.user.id).toBe(ada.id);
		expect(ticket.purpose.command).toContain(SECRET_COMMAND);
		agentFinishes(relay, ticket, agentAttaches(relay, ticket), 0);
		expect(database.select().from(riskEvents).all()).toMatchObject([
			{ id: runId, outcome: 'approved', rule: 'reads-secrets' }
		]);
	});

	it('RA2: its page says which rule held it, that it waits, and who decided', async () => {
		const { database, ada, bob, context, run, approval } = await setUp();
		const runId = await run(ada, SECRET_COMMAND);
		const origin = () => {
			const found = findRun(database, runId);
			if (found === undefined) throw new Error('no run');
			return originOf(database, found, []);
		};
		expect(origin()).toEqual({
			kind: 'person',
			held: { rule: ruleText(database, 'reads-secrets').name, decision: { kind: 'pending' } }
		});
		await approvePending(context(bob), runId, approval(SECRET_COMMAND));
		expect(origin()).toMatchObject({ held: { decision: { kind: 'approved', by: bob.name } } });
	});

	it('RA3: a denied command never runs, and an ordinary one is not held', async () => {
		const { bob, ada, tickets, context, run, approval, statusOf } = await setUp();
		const risky = await run(ada, SECRET_COMMAND);
		expect(denyPending(context(bob), risky, 'why?')).toEqual({ kind: 'denied', runId: risky });
		expect(await approvePending(context(bob), risky, approval(SECRET_COMMAND))).toMatchObject({
			kind: 'refused',
			status: 409
		});
		expect(tickets).toEqual([]);
		const plain = await run(ada, 'uptime');
		expect(statusOf(plain)).toBe('running');
		expect(tickets).toHaveLength(1);
	});

	it('RA3: the only admin cannot approve their own without two-factor from before they asked', async () => {
		const { ada, tickets, context, run, approval } = await setUp(1);
		const runId = await run(ada, SECRET_COMMAND);
		const result = await approvePending(context(ada), runId, approval(SECRET_COMMAND));
		expect(result).toMatchObject({ kind: 'refused', status: 403 });
		expect(tickets).toEqual([]);
	});

	it('RA3: a held command does not run for someone who lost their access while it waited', async () => {
		const { database, ada, bob, tickets, context, run, approval } = await setUp();
		const runId = await run(ada, SECRET_COMMAND);
		database.$client.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').run(NOW, ada.id);
		expect(await approvePending(context(bob), runId, approval(SECRET_COMMAND))).toMatchObject({
			kind: 'refused',
			status: 409
		});
		expect(tickets).toEqual([]);
	});

	it('RA4: a check that breaks holds the command, whatever it is', async () => {
		const { database, ada, tickets, run, statusOf } = await setUp();
		// A level this version does not know makes the rules throw, as a damaged row would.
		database.$client
			.prepare(
				"INSERT INTO risk_rules (id, name, phrase, level, updated_at, updated_by) VALUES ('x', 'x', NULL, 'hold', 0, ?)"
			)
			.run(ada.id);
		database.$client.exec('ALTER TABLE risk_allowed_commands RENAME TO gone');
		database.$client.exec('ALTER TABLE risk_rules RENAME COLUMN level TO broken');
		expect(
			checkCommand(
				database,
				ada.id,
				[{ osFamily: 'linux', command: 'uptime' }],
				{ kind: 'none' },
				NOW
			)
		).toMatchObject({ kind: 'held', rule: { id: 'unchecked' } });
		database.$client.exec('ALTER TABLE risk_rules RENAME COLUMN broken TO level');
		expect(statusOf(await run(ada, 'uptime'))).toBe('running');
		expect(tickets).toHaveLength(1);
	});

	it('RA7: Watch only records and tells admins, and changes nothing; Off does neither', async () => {
		const { database, ada, tickets, run, statusOf } = await setUp();
		mode(database, 'watch');
		expect(statusOf(await run(ada, SECRET_COMMAND))).toBe('running');
		expect(tickets).toHaveLength(1);
		expect(database.select().from(riskEvents).all()).toMatchObject([{ outcome: 'watched' }]);
		mode(database, 'off');
		await run(ada, SECRET_COMMAND);
		expect(database.select().from(riskEvents).all()).toHaveLength(1);
	});

	it('RA13: no record of a match holds the command', async () => {
		const { database, ada, bob, context, run } = await setUp();
		denyPending(context(bob), await run(ada, 'cat /etc/shadow # hunter2'), '');
		expect(recorded(database)).toContain('Reads secrets');
		expect(recorded(database)).not.toMatch(/hunter2|\/etc\/shadow/);
	});
});

describe('holding a file action (SPEC-RISKY-ACTIONS RA5)', () => {
	async function files() {
		const base = await setUpFiles();
		const agent = fakeAgent(base.relay, base.machineId);
		mode(base.database, 'on');
		const bob = toConsoleUser(
			await addTestUser(base.database, {
				email: 'bob@example.com',
				role: 'admin',
				password: PASSWORD
			})
		);
		const decider = {
			database: base.database,
			secretsKey: SECRETS_KEY,
			...(({ user, sessionToken }) => ({ user, sessionToken }))(signedIn(base.database, bob)),
			ip: '192.0.2.8',
			now: NOW
		};
		return { ...base, agent, bob, decider };
	}

	const SHADOW = { path: '/etc/shadow', method: 'GET', range: null, ifRange: null } as const;

	it('RA5: is refused before the machine is asked; one approval lets exactly that happen once', async () => {
		const { context, admin, agent, database, bob, decider } = await files();
		const ask = () => downloadFile(context(admin), SHADOW);
		expect(await ask()).toMatchObject({ kind: 'refused', status: 409 });
		expect(await ask()).toMatchObject({ kind: 'refused', status: 409 });
		expect(agent.requests).toEqual([]);
		expect(pendingFileActionsFor(database, admin)).toEqual([]);
		const [request] = pendingFileActionsFor(database, bob);
		expect(pendingFileActionsFor(database, bob)).toHaveLength(1);
		if (request === undefined) throw new Error('nothing waits');
		expect(request.description).toBe('Download /etc/shadow');
		expect(fileActionView({ ...decider, user: admin }, request.requestId)).toBeUndefined();
		expect(
			await approveFileAction({ ...decider, user: admin }, request.requestId, { kind: 'none' })
		).toMatchObject({ kind: 'refused', status: 404 });
		expect(await approveFileAction(decider, request.requestId, { kind: 'none' })).toMatchObject({
			kind: 'decided'
		});
		// Something else is still held; this one goes to the machine, once.
		expect(await deleteEntries(context(admin), '/etc', ['shadow'], false)).toMatchObject({
			kind: 'refused',
			status: 409
		});
		await ask();
		const asked = agent.requests.length;
		expect(asked).toBeGreaterThan(0);
		expect(await ask()).toMatchObject({ kind: 'refused', status: 409 });
		expect(agent.requests).toHaveLength(asked);
	});

	it('RA5: an upload says whether it replaces, and an approval is for that alone', async () => {
		const { context, admin, database, bob, decider } = await files();
		const target = { dir: '/root/.ssh', name: 'authorized_keys', size: 20 };
		const upload = (replace: boolean) => beginUpload(context(admin), { ...target, replace });
		expect(await upload(false)).toMatchObject({ kind: 'refused', status: 409 });
		const [request] = pendingFileActionsFor(database, bob);
		expect(request?.description).toContain('BMuster does not look at what is in it.');
		await approveFileAction(decider, request?.requestId ?? '', { kind: 'none' });
		expect(await upload(true)).toMatchObject({ kind: 'refused', status: 409 });
		expect(pendingFileActionsFor(database, bob)[0]?.description).toContain(
			'over the file that is there'
		);
		expect(await upload(false)).toMatchObject({ kind: 'ok' });
	});

	it('RA5: a name that turns the text around is written out for the approver', async () => {
		const { context, admin, database, bob } = await files();
		await deleteEntries(context(admin), '/etc', ['shadow', 'a\u202Etxt'], false);
		const shown = pendingFileActionsFor(database, bob)[0]?.description ?? '';
		expect(shown).toContain('U+202E');
		expect(shown).not.toContain('\u202E');
	});

	it('RA5, RA13: a denied one stays refused, and its path is wiped', async () => {
		const { context, admin, database, bob, decider } = await files();
		await downloadFile(context(admin), SHADOW);
		const id = pendingFileActionsFor(database, bob)[0]?.requestId ?? '';
		expect(denyFileAction(decider, id, 'no')).toMatchObject({ kind: 'decided' });
		expect(recorded(database)).not.toContain('/etc/shadow');
		expect(await downloadFile(context(admin), SHADOW)).toMatchObject({ kind: 'refused' });
	});

	it('RA5, LV4: one nobody decided ends for everybody at the same moment, with one outcome', async () => {
		const { context, admin, database, bob, decider } = await files();
		await downloadFile(context(admin), SHADOW);
		const id = pendingFileActionsFor(database, bob)[0]?.requestId ?? '';
		const later = NOW + 60 * MINUTE;
		expireFileActions(database, later);
		expect(pendingFileActionsFor(database, bob)).toEqual([]);
		expireFileActions(database, later);
		expect(settledFileAction({ ...decider, now: later }, id)).toBe('expired');
		expect(riskRulesView(database, later).recent).toMatchObject([{ outcome: 'expired' }]);
		const ended = database.select().from(auditEntries).all();
		expect(ended.filter((entry) => entry.kind === 'risky-action-expired')).toHaveLength(1);
		expect(recorded(database)).not.toContain('/etc/shadow');
	});

	it('RA9: a paused account loses what waits and what was approved but not done', async () => {
		const { context, admin, agent, database, bob, decider } = await files();
		await downloadFile(context(admin), SHADOW);
		const id = pendingFileActionsFor(database, bob)[0]?.requestId ?? '';
		await approveFileAction(decider, id, { kind: 'none' });
		await deleteEntries(context(admin), '/etc', ['shadow'], false);
		cancelFileActionsOf(database, admin.id, NOW);
		expect(pendingFileActionsFor(database, bob)).toEqual([]);
		expect(
			riskRulesView(database, NOW)
				.recent.map(({ outcome }) => outcome)
				.sort()
		).toEqual(['approved', 'cancelled']);
		expect(await downloadFile(context(admin), SHADOW)).toMatchObject({ kind: 'refused' });
		expect(agent.requests).toEqual([]);
	});
});

describe('the terminal (SPEC-RISKY-ACTIONS RA6)', () => {
	it('RA6: records which rule a line matched, never the line, and stops nothing', async () => {
		const { database, ada, machineId } = await setUp();
		const watcher = watchTerminal(
			database,
			{
				id: crypto.randomUUID(),
				kind: 'terminal',
				shell: 'bash',
				userId: ada.id,
				userName: ada.name,
				viewer: { kind: 'user' },
				machineId,
				ip: '192.0.2.7',
				openedAt: NOW
			},
			{ name: 'mint', osFamily: 'linux' }
		);
		const type = (text: string) => {
			watcher.typed(new TextEncoder().encode(text));
		};
		type('ls -l\r');
		mode(database, 'off');
		type('cat /etc/shadow\r');
		mode(database, 'on');
		expect(database.select().from(riskEvents).all()).toEqual([]);
		type('cat /etc/shadow\r');
		expect(database.select().from(riskEvents).all()).toMatchObject([
			{ way: 'terminal', rule: 'reads-secrets', outcome: 'watched', machineId }
		]);
		expect(recorded(database)).not.toContain('/etc/shadow');
		// A pasted block is one action: the worst line in it, wherever it stands.
		type('whoami; id; uname -a; ip a; ss -tlnp; ps aux\rvssadmin list\rrm -rf /\r');
		const [, pasted, ...more] = database.select().from(riskEvents).all();
		expect(pasted).toMatchObject({ level: 'hold' });
		expect(more).toEqual([]);
	});
});

describe('pausing an account (SPEC-RISKY-ACTIONS part 2)', () => {
	it('RA8, RA9: three held commands pause it: its sessions end and what waits is cancelled', async () => {
		const { database, ada, relay, runner, clock, run, statusOf } = await setUp();
		const first = await run(ada, SECRET_COMMAND);
		await run(ada, 'cat /etc/gshadow');
		expect(findUserById(database, ada.id)?.pausedAt).toBeNull();
		await run(ada, SECRET_COMMAND);
		const row = findUserById(database, ada.id);
		if (row === undefined) throw new Error('gone');
		expect(isPaused(row)).toBe(true);
		stopEverythingOf({ database, relay, runner }, ada.id, clock.now);
		expect(statusOf(first)).toBe('cancelled');
	});

	it('RA8: one risky action soon after signing in with a new device, or after weakening a rule, is enough', async () => {
		const { database, ada, run } = await setUp();
		changeRiskRule(
			database,
			{ userId: ada.id, ip: '192.0.2.7' },
			{ id: 'hides-tracks', level: 'off' },
			NOW
		);
		await run(ada, SECRET_COMMAND);
		expect(findUserById(database, ada.id)?.pausedReason).toContain('weaker');

		const other = await setUp();
		other.database
			.insert(knownDevices)
			.values(
				[NOW - 40 * 86_400_000, NOW].map((seen, index) => ({
					id: crypto.randomUUID(),
					userId: other.ada.id,
					tokenHash: `device-${String(index)}`,
					firstSeenAt: new Date(seen),
					lastSeenAt: new Date(NOW)
				}))
			)
			.run();
		await other.run(other.ada, SECRET_COMMAND);
		expect(findUserById(other.database, other.ada.id)?.pausedReason).toContain('new device');
	});

	it('RA8: many different machines in 10 minutes pause it, unless that is usual for them', async () => {
		const { database, ada, bob } = await setUp();
		const opened = (user: ConsoleUser, count: number, at: number) => {
			database
				.insert(auditEntries)
				.values(
					Array.from({ length: count }, (_, index) => ({
						id: crypto.randomUUID(),
						at: new Date(at + index),
						actorUserId: user.id,
						kind: 'session-opened' as const,
						target: `m${String(index)}`,
						machineId: `m${String(index)}`,
						detail: JSON.stringify({ type: 'terminal' })
					}))
				)
				.run();
		};
		opened(ada, 9, NOW);
		pauseIfTooManyMachines(database, ada.id, '192.0.2.7', NOW + MINUTE);
		expect(findUserById(database, ada.id)?.pausedAt).toBeNull();
		opened(bob, 8, NOW - 86_400_000);
		opened(bob, 12, NOW);
		pauseIfTooManyMachines(database, bob.id, '192.0.2.7', NOW + MINUTE);
		expect(findUserById(database, bob.id)?.pausedAt).toBeNull();
		opened(ada, 10, NOW);
		pauseIfTooManyMachines(database, ada.id, '192.0.2.7', NOW + MINUTE);
		expect(findUserById(database, ada.id)?.pausedAt).not.toBeNull();
	});

	it('RA10, RA11: the last active admin is signed out, never paused; another admin lifts a pause', async () => {
		const only = await setUp(1);
		for (let index = 0; index < 3; index += 1) await only.run(only.ada, SECRET_COMMAND);
		expect(findUserById(only.database, only.ada.id)?.pausedAt).toBeNull();
		// Nor does a way in go on that an intruder may have made.
		expect(only.database.select().from(consoleSessions).all()).toEqual([]);

		const { database, ada, bob, run } = await setUp();
		for (let index = 0; index < 3; index += 1) await run(ada, SECRET_COMMAND);
		expect(findUserById(database, ada.id)?.pausedAt).not.toBeNull();
		resumeAccount(database, { userId: bob.id, ip: '192.0.2.8' }, ada.id, 'Spoke to Ada', NOW);
		expect(findUserById(database, ada.id)?.pausedAt).toBeNull();
	});

	it('RA7, RA8: on Watch only it is written down once and nobody is paused', async () => {
		const { database, ada, run } = await setUp();
		mode(database, 'watch');
		for (let index = 0; index < 5; index += 1) await run(ada, SECRET_COMMAND);
		expect(findUserById(database, ada.id)?.pausedAt).toBeNull();
		const events = database.select().from(riskEvents).all();
		expect(events.filter((event) => event.rule === 'would-pause')).toHaveLength(1);
	});
});

describe('changing the rules (SPEC-RISKY-ACTIONS RA12)', () => {
	it('RA12: an added phrase holds, a level counts at once, and each change is audited', async () => {
		const { database, ada, bob, run, statusOf } = await setUp();
		const source = { userId: bob.id, ip: '192.0.2.8' };
		addRiskRule(database, source, { name: 'Payroll', phrase: '/srv/payroll' }, NOW);
		expect(statusOf(await run(ada, 'ls /srv/Payroll'))).toBe('pending-approval');
		const rule = riskRulesView(database, NOW + MINUTE).rules.find((entry) => entry.added);
		expect(rule).toMatchObject({ name: 'Payroll', level: 'hold', matches: 1 });
		changeRiskRule(database, source, { id: rule?.id ?? '', level: 'off' }, NOW);
		expect(statusOf(await run(ada, 'ls /srv/payroll'))).toBe('running');
		expect(removeRiskRule(database, source, 'reads-secrets', NOW)).toMatchObject({ status: 404 });
		expect(removeRiskRule(database, source, rule?.id ?? '', NOW)).toEqual({ kind: 'changed' });
		expect(database.select().from(riskRules).all()).toEqual([]);
		const changes = database
			.select()
			.from(auditEntries)
			.where(eq(auditEntries.kind, 'risk-rule-changed'))
			.all();
		expect(changes).toHaveLength(3);
	});
});

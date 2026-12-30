import { afterEach, describe, expect, it } from 'vitest';
import type { Consent, Permission } from '#lib/domain/access/access.ts';
import { getStorageInput, rescanStorageInput } from '#lib/schemas/mcp/storage-tools.ts';
import { grantAccess } from '#tests/helpers/access.ts';
import {
	asAsked,
	connect,
	disconnectAgents,
	setUpAssistantRuns
} from '#tests/helpers/assistant-runs.ts';
import { disconnectFakeAgents, fakeAgent, setUpFiles } from '#tests/helpers/files-agent.ts';
import { NOW, signedIn } from '#tests/helpers/people.ts';
import { addSaved } from '#tests/helpers/saved-commands.ts';
import {
	disconnectSessionFilesAgents,
	fakeAgent as fakeUserAgent,
	setUp as setUpSessionFiles
} from '#tests/helpers/session-files-agent.ts';
import { setUpStorageAssistant } from '#tests/helpers/storage-assistant.ts';
import { updateRule } from '../access/rules.ts';
import { approvalViewFor } from '../commands/approval-views.ts';
import { approveRun, requestAssistantRun } from '../commands/assistant-runs.ts';
import { machinesOf } from '../commands/command-runs.ts';
import { planRun, startRun, type CommandContext } from '../commands/commands.ts';
import {
	listSavedForAssistant,
	runSavedForAssistant
} from '../commands/saved-command-assistant.ts';
import { planSavedRun, startSavedRun } from '../commands/saved-command-runs.ts';
import { getStorageTool, rescanStorageTool } from '../mcp/storage-tools.ts';
import { approveCleanupRequest, requestCleanup } from '../sessions/cleanup-requests.ts';
import { listFolder } from '../sessions/files.ts';
import { sendTarget } from '../sessions/session-files.ts';
import { openTerminalSession } from '../sessions/sessions.ts';
import { startCleanup } from '../sessions/storage-cleanup.ts';
import { requestRescan, storageSummary } from '../sessions/storage.ts';

/**
 * RC7 (SPEC-RECHECK part B): until BMuster can ask the person at the screen, a rule that asks
 * first refuses everything that acts on the machine, not only the desktop.
 */

afterEach(() => {
	disconnectAgents();
	disconnectFakeAgents();
	disconnectSessionFilesAgents();
});

const ASKS = 'asks the person at the screen first';
const saysSo = { kind: 'refused', message: expect.stringContaining(ASKS) as unknown };

describe('RC7: people under a rule that asks first', () => {
	async function files() {
		const setup = await setUpFiles();
		const agent = fakeAgent(setup.relay, setup.machineId);
		const give = (consent: Consent) =>
			grantAccess(setup.database, {
				adminId: setup.admin.id,
				name: `Files ${consent}`,
				memberIds: [setup.pat.id],
				machineIds: [setup.machineId],
				permissions: ['view', 'terminal', 'files'],
				consent
			});
		return { ...setup, agent, give };
	}

	it('RC7: a terminal is refused, and an unattended rule for it wins', async () => {
		const { database, relay, pat, machineId, context, give } = await files();
		give('ask');
		const open = () =>
			openTerminalSession(
				database,
				relay,
				context(pat).secretsKey,
				signedIn(database, pat),
				machineId,
				{ kind: 'terminal', shell: 'bash', cols: 80, rows: 24 },
				'192.0.2.1',
				NOW
			);
		expect(open()).toMatchObject({ ...saysSo, status: 409 });
		give('unattended');
		expect(open().kind).toBe('opened');
	});

	it('RC7: files, storage scans and clean-ups are refused, and never reach the machine', async () => {
		const { pat, admin, context, agent, give } = await files();
		give('ask');
		const mine = context(pat);
		expect(await listFolder(mine, '/srv')).toMatchObject({ ...saysSo, status: 409 });
		expect(await storageSummary(mine)).toMatchObject(saysSo);
		expect(await requestRescan(mine, {})).toMatchObject(saysSo);
		expect(await startCleanup(mine, ['old-var-tmp'], {})).toMatchObject(saysSo);
		expect(agent.requests).toEqual([]);
		// An admin holds the permission anyway, and so does someone with an unattended rule.
		expect((await listFolder(context(admin), '/srv')).kind).toBe('ok');
		give('unattended');
		expect((await listFolder(mine, '/srv')).kind).toBe('ok');
	});

	it('RC7: files through a screen are refused when either permission asks first', async () => {
		for (const asking of ['files', 'desktop-control'] as const) {
			const { database, admin, pat, machineId, relay, context, desktop } =
				await setUpSessionFiles();
			fakeUserAgent(relay, machineId);
			const give = (permissions: Permission[], consent: Consent) =>
				grantAccess(database, {
					adminId: admin.id,
					name: `${consent} ${asking}`,
					memberIds: [pat.id],
					machineIds: [machineId],
					permissions,
					consent
				});
			const session = desktop(pat, 'control');
			const control: Permission[] = ['view', 'desktop-view', 'desktop-control'];
			give(asking === 'files' ? ['view', 'files'] : control, 'ask');
			give(asking === 'files' ? control : ['view', 'files'], 'unattended');
			expect(await sendTarget(context(pat), session), asking).toMatchObject(saysSo);
			disconnectSessionFilesAgents();
		}
	});
});

/** Pat's one rule, on the machines the helper gave her, now asks first. */
async function commandsAskFirst() {
	const setup = await setUpAssistantRuns();
	const { database, people, rules } = setup;
	const askFirst = (rule: keyof typeof rules, permissions: Permission[]) =>
		updateRule(
			database,
			people.admin.id,
			rules[rule].ruleId,
			{
				userGroupId: rules[rule].userGroupId,
				machineGroupId: rules[rule].machineGroupId,
				permissions,
				consent: 'ask'
			},
			NOW
		);
	return { ...setup, askFirst };
}

const PAT_RULE: Permission[] = ['view', 'ai-view', 'ai-commands', 'run-commands'];

const oneMachine = (machineId: string) => ({
	machineIds: [machineId],
	scripts: [{ osFamily: 'linux' as const, shell: 'sh' as const, command: 'uptime' }],
	timeoutMs: 30_000,
	confirmCount: 1,
	recheck: { kind: 'none' as const },
	rerunOf: null
});

describe('RC7: commands under a rule that asks first', () => {
	it('RC7: a run and a saved command are refused whole, and Review says why', async () => {
		const { database, machine, people, consoleAs, askFirst } = await commandsAskFirst();
		const tickets = connect(machine.mint);
		askFirst('patAi', PAT_RULE);
		expect(planRun(consoleAs('pat'), [machine.mint])).toMatchObject({
			machines: [{ plan: { kind: 'skipped', reason: 'asks-first' } }]
		});
		expect(await startRun(consoleAs('pat'), oneMachine(machine.mint))).toMatchObject(saysSo);
		const saved = addSaved(database, people.admin.id);
		const request = { version: 1, machineIds: [machine.mint], values: { mount: '/var' } };
		expect(planSavedRun(consoleAs('pat'), saved, request)).toMatchObject({
			machines: [{ plan: { kind: 'skipped', reason: 'asks-first' } }]
		});
		expect(
			await startSavedRun(consoleAs('pat'), saved, {
				...request,
				confirmCount: 1,
				recheck: { kind: 'none' }
			})
		).toMatchObject(saysSo);
		expect(tickets).toEqual([]);
		expect((await startRun(consoleAs('admin'), oneMachine(machine.mint))).kind).toBe('started');
	});

	it('RC7: a machine waiting its turn is skipped once its rule asks first', async () => {
		const { database, machine, consoleAs, askFirst, relay, clock } = await commandsAskFirst();
		// Ten machines run at once, so with none connected this one is still to come: hold it back
		// between the start and its turn by changing the rule in the same tick.
		const tickets = connect(machine.mint);
		const context: CommandContext = consoleAs('pat');
		const held = {
			...context,
			runner: {
				...context.runner,
				begin: (runId: string, ip: string) => {
					askFirst('patAi', PAT_RULE);
					context.runner.begin(runId, ip);
				}
			}
		};
		const started = await startRun(held, oneMachine(machine.mint));
		if (started.kind !== 'started') throw new Error(started.message);
		expect(tickets).toEqual([]);
		expect(relay.runningRecords()).toEqual([]);
		expect(clock.now).toBeGreaterThan(NOW);
		expect(machinesOf(database, [started.runId])).toMatchObject([
			{ status: 'skipped', skipReason: expect.stringContaining('asks') as unknown }
		]);
	});

	it('RC7: an AI assistant can neither ask for a command nor run a saved one', async () => {
		const { database, people, machine, tools, assistantOf, askFirst } = await commandsAskFirst();
		const tickets = connect(machine.mint);
		addSaved(database, people.admin.id);
		const principal = await assistantOf('pat');
		const context = { ...tools(principal), now: NOW };
		askFirst('patAi', PAT_RULE);
		const asked = requestAssistantRun(context, {
			machines: [machine.mint],
			shell: 'sh',
			command: 'uptime',
			timeoutSeconds: 30,
			reason: 'Check'
		});
		expect(asked).toMatchObject(saysSo);
		expect(
			runSavedForAssistant(context, {
				command: 'Free space',
				machines: [machine.mint],
				parameters: { mount: '/var' },
				reason: 'Check'
			})
		).toMatchObject(saysSo);
		expect(listSavedForAssistant(context).commands).toEqual([]);
		expect(tickets).toEqual([]);
	});

	it('RC7: a request already waiting cannot be approved once either side asks first', async () => {
		for (const side of ['requester', 'approver'] as const) {
			const setup = await commandsAskFirst();
			const { machine, tools, assistantOf, askFirst, consoleAs, database, people } = setup;
			const principal = await assistantOf('pat');
			const asked = requestAssistantRun(
				{ ...tools(principal), now: setup.clock.now },
				{
					machines: [machine.mint],
					shell: 'sh',
					command: 'uptime',
					timeoutSeconds: 30,
					reason: 'Check'
				}
			);
			if (asked.kind !== 'requested') throw new Error(asked.message);
			askFirst('patAi', PAT_RULE);
			if (side === 'approver') {
				// Nothing asks first for the assistant now, but the approver's own rule still does.
				grantAccess(database, {
					adminId: people.admin.id,
					name: 'AI unattended',
					memberIds: [people.pat.id],
					machineIds: [machine.mint],
					permissions: ['view', 'ai-view', 'ai-commands'],
					consent: 'unattended'
				});
			}
			expect(
				await approveRun(consoleAs('pat'), asked.runId, asAsked('uptime', 30_000, 1)),
				side
			).toMatchObject(saysSo);
			if (side === 'approver') {
				expect(approvalViewFor(consoleAs('pat'), asked.runId)?.decide.kind).toBe('no');
			}
			disconnectAgents();
		}
	});
});

describe('RC7: an AI assistant’s storage tools under a rule that asks first', () => {
	const ALL: Permission[] = ['view', 'run-commands', 'ai-view', 'ai-commands', 'files'];

	it('RC7: reads, rescans and clean-ups are refused, and never reach the machine', async () => {
		const { tools, asking, machineId, agent } = await setUpStorageAssistant(ALL, 'ask');
		const problem = { kind: 'error', message: expect.stringContaining(ASKS) as unknown };
		expect(
			await getStorageTool(tools(), getStorageInput.parse({ machine: machineId }))
		).toMatchObject(problem);
		expect(
			await rescanStorageTool(tools(), rescanStorageInput.parse({ machine: machineId }))
		).toMatchObject(problem);
		expect(
			await requestCleanup(asking(), { id: machineId, name: 'mint' }, ['old-var-tmp'], 'Full')
		).toMatchObject(saysSo);
		expect(agent.requests).toEqual([]);
	});

	it('RC7: a clean-up already waiting cannot be approved', async () => {
		const setup = await setUpStorageAssistant(ALL);
		const requested = await requestCleanup(
			setup.asking(),
			{ id: setup.machineId, name: 'mint' },
			['old-var-tmp'],
			'Full'
		);
		if (requested.kind !== 'requested') throw new Error(requested.message);
		updateRule(
			setup.database,
			setup.admin.id,
			setup.rule.ruleId,
			{
				userGroupId: setup.rule.userGroupId,
				machineGroupId: setup.rule.machineGroupId,
				permissions: ALL,
				consent: 'ask'
			},
			NOW
		);
		expect(
			await approveCleanupRequest(setup.deciding(setup.pat), requested.requestId, { kind: 'none' })
		).toMatchObject(saysSo);
		expect(setup.agent.requests.map((request) => request.op)).toEqual(['storage-cleanup-sizes']);
	});
});

import { describe, expect, it } from 'vitest';
import type { AiReach } from '#lib/domain/mcp/mcp.ts';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import { grantAccess } from '#tests/helpers/access.ts';
import { enrolFakeAgent, testDatabase } from '#tests/helpers/fake-agent.ts';
import { addTestUser, changedBy, NOW } from '#tests/helpers/people.ts';
import { listAudit } from '../audit/audit.ts';
import { machineIdsWith, permissionsFor } from '../access/access.ts';
import { readAiReach } from '../access/ai-reach.ts';
import { listAccessRules, updateRule } from '../access/rules.ts';
import { toConsoleUser } from '../users/users.ts';
import { aiAccessView } from './ai-access.ts';
import { writeAiReach, writeMcpSettings } from './mcp-settings.ts';

/**
 * Pat (a member) sees `mint` and `office` and may run commands on `mint`; `payroll` is not theirs.
 * An AI rule opens `mint` and `office` to Pat's assistant, for commands on both.
 */
async function setUp() {
	const database = testDatabase();
	const admin = toConsoleUser(
		await addTestUser(database, { email: 'ada@example.com', role: 'admin', password: null })
	);
	const pat = toConsoleUser(
		await addTestUser(database, { email: 'pat@example.com', role: 'member', password: null })
	);
	const machine = {
		mint: enrolFakeAgent(database, NOW).machineId,
		office: enrolFakeAgent(database, NOW).machineId,
		payroll: enrolFakeAgent(database, NOW).machineId
	};
	grantAccess(database, {
		adminId: admin.id,
		name: 'Pat runs',
		memberIds: [pat.id],
		machineIds: [machine.mint],
		permissions: ['view', 'run-commands'],
		consent: 'unattended'
	});
	const ai = grantAccess(database, {
		adminId: admin.id,
		name: 'AI people',
		memberIds: [pat.id],
		machineIds: [machine.mint, machine.office],
		permissions: ['view', 'ai-view', 'ai-commands'],
		consent: 'unattended'
	});
	writeMcpSettings(
		database,
		changedBy(admin.id),
		{ enabled: true, userGroupId: ai.userGroupId },
		NOW
	);
	const reach = (user: ConsoleUser) => ({
		sees: machineIdsWith(database, user, 'ai-view'),
		asks: machineIdsWith(database, user, 'ai-commands')
	});
	const choose = (next: AiReach): void => {
		writeAiReach(database, changedBy(admin.id), next, NOW);
	};
	return { database, admin, pat, machine, ai, reach, choose };
}

describe('an assistant reaches only what its person can (SPEC-MCP M58, M59)', () => {
	it('M58, M59: the person’s own access is the limit in every mode, for members and admins', async () => {
		const { database, admin, pat, machine, reach, choose } = await setUp();
		const { mint, office, payroll } = machine;
		// A server that never chose: rules decide, and asking needs the person's Run commands too.
		expect(reach(pat)).toEqual({ sees: new Set([mint, office]), asks: new Set([mint]) });
		expect(reach(admin)).toEqual({ sees: new Set(), asks: new Set() });
		choose('view');
		expect(reach(pat)).toEqual({ sees: new Set([mint, office]), asks: new Set() });
		expect(reach(admin)).toEqual({ sees: new Set([mint, office, payroll]), asks: new Set() });
		choose('ask');
		expect(reach(pat)).toEqual({ sees: new Set([mint, office]), asks: new Set([mint]) });
		expect(reach(admin)).toEqual({
			sees: new Set([mint, office, payroll]),
			asks: new Set([mint, office, payroll])
		});
		// The one-machine answer agrees with the list, in each mode.
		for (const mode of ['rules', 'view', 'ask'] as const) {
			choose(mode);
			for (const user of [admin, pat]) {
				const { sees, asks } = reach(user);
				for (const id of Object.values(machine)) {
					const held = permissionsFor(database, user, id).map((grant) => grant.permission);
					expect(held.includes('ai-view')).toBe(sees.has(id));
					expect(held.includes('ai-commands')).toBe(asks.has(id));
				}
			}
		}
	});

	it('M59: when either the person’s access or the AI rule asks at the screen, the assistant asks', async () => {
		const { database, admin, pat, machine, ai } = await setUp();
		const consentOf = () =>
			permissionsFor(database, pat, machine.mint).find(
				(grant) => grant.permission === 'ai-commands'
			)?.consent;
		expect(consentOf()).toBe('unattended');
		const permissions = ['view', 'ai-view', 'ai-commands'] as const;
		updateRule(
			database,
			admin.id,
			ai.ruleId,
			{
				userGroupId: ai.userGroupId,
				machineGroupId: ai.machineGroupId,
				permissions: [...permissions],
				consent: 'ask'
			},
			NOW
		);
		expect(consentOf()).toBe('ask');
	});
});

describe('the choice (SPEC-MCP M60, M62)', () => {
	it('M60, M62: rules until an admin chooses; a change touches no rule and is audited once', async () => {
		const { database, admin, choose } = await setUp();
		expect(readAiReach(database)).toBe('rules');
		const before = listAccessRules(database);
		choose('ask');
		expect(readAiReach(database)).toBe('ask');
		expect(listAccessRules(database)).toEqual(before);
		const [entry] = listAudit(database, 1);
		expect(entry).toMatchObject({
			kind: 'setting-changed',
			actorUserId: admin.id,
			target: 'What AI assistants may reach'
		});
		choose('ask');
		expect(listAudit(database, 1)[0]?.id).toBe(entry?.id);
	});
});

describe('what the panel shows (SPEC-MCP M61)', () => {
	it('M61: each person’s real numbers, and no group while nobody may connect', async () => {
		const { database, pat, choose } = await setUp();
		expect(aiAccessView(database)).toEqual({
			kind: 'group',
			reach: 'rules',
			people: [{ userId: pat.id, name: pat.name, canView: 2, canAsk: 1 }],
			allMachinesRule: { kind: 'none' }
		});
		choose('view');
		expect(aiAccessView(database)).toMatchObject({
			reach: 'view',
			people: [{ canView: 2, canAsk: 0 }]
		});
		expect(aiAccessView(testDatabase())).toEqual({ kind: 'no-group' });
	});
});

import { eq, inArray } from 'drizzle-orm';
import {
	PERMISSIONS,
	type Consent,
	type Grant,
	type Permission
} from '#lib/domain/access/access.ts';
import type { AiReach } from '#lib/domain/mcp/mcp.ts';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import { storedPermissionsSchema } from '#lib/schemas/access/access.ts';
import {
	accessRules,
	machineGroupMembers,
	machineGroups,
	userGroupMembers
} from '../../database/schema.ts';
import type { Queryable } from '../../database/connection.ts';
import { activeMachineNames, isActiveMachine } from '../machines/machine-views.ts';
import { enabledAdmins } from '../users/users.ts';
import { readAiReach } from './ai-reach.ts';

/**
 * The one answer to "what may this person do on this machine" (SPEC-ACCESS
 * A5, AGENTS.md §11). Admins have every permission on every machine and
 * connect unattended. A member has the union of every rule whose user group
 * they are in and whose machine group holds the machine; a permission is
 * unattended when any rule giving it says so. Removed machines give nothing.
 *
 * `ai-view` and `ai-commands` say what an AI assistant may do as the person, and never go past
 * the person's own `view` and `run-commands` (SPEC-MCP M58, M59), admins included. Within that,
 * the admin's choice decides (ai-reach.ts): only where a rule opens the machine to AI (M3, M35),
 * or wherever the person's own access reaches.
 */

type MemberRule = {
	machineGroupId: string;
	allMachines: boolean;
	permissions: Permission[];
	consent: Consent;
};

/** What an assistant may do, and the permission its person must hold for it (SPEC-MCP M58, M59). */
const AI_LIMITS = [
	{ ai: 'ai-view', own: 'view' },
	{ ai: 'ai-commands', own: 'run-commands' }
] as const satisfies readonly { ai: Permission; own: Permission }[];

function aiLimitOf(permission: Permission): (typeof AI_LIMITS)[number] | undefined {
	return AI_LIMITS.find((limit) => limit.ai === permission);
}

/** Where an AI permission comes from now: a rule, the person's own access, or nowhere. */
function aiSource(reach: AiReach, ai: (typeof AI_LIMITS)[number]['ai']): 'rule' | 'own' | 'none' {
	switch (reach) {
		case 'rules':
			return 'rule';
		case 'view':
			return ai === 'ai-view' ? 'own' : 'none';
		case 'ask':
			return 'own';
	}
}

const ADMIN_DEFAULTS: Grant[] = PERMISSIONS.filter(
	(permission) => aiLimitOf(permission) === undefined
).map((permission) => ({ permission, consent: 'unattended' }));

/** Every rule that applies to this member, through any of their user groups. */
function rulesFor(database: Queryable, userId: string): MemberRule[] {
	return database
		.select({
			machineGroupId: accessRules.machineGroupId,
			builtIn: machineGroups.builtIn,
			permissions: accessRules.permissions,
			consent: accessRules.consent
		})
		.from(accessRules)
		.innerJoin(userGroupMembers, eq(userGroupMembers.userGroupId, accessRules.userGroupId))
		.innerJoin(machineGroups, eq(machineGroups.id, accessRules.machineGroupId))
		.where(eq(userGroupMembers.userId, userId))
		.all()
		.map((row) => ({
			machineGroupId: row.machineGroupId,
			allMachines: row.builtIn === 'all',
			permissions: storedPermissionsSchema.parse(JSON.parse(row.permissions)),
			consent: row.consent
		}));
}

/** The union of the rules' permissions, in PERMISSIONS order; unattended if any rule says so. */
function unionOf(rules: MemberRule[]): Grant[] {
	return PERMISSIONS.flatMap((permission) => {
		const giving = rules.filter((rule) => rule.permissions.includes(permission));
		if (giving.length === 0) {
			return [];
		}
		const consent: Consent = giving.some((rule) => rule.consent === 'unattended')
			? 'unattended'
			: 'ask';
		return [{ permission, consent }];
	});
}

/** The union of the person's own rules that reach this machine; nothing for a removed one. */
function rulesGrantsFor(database: Queryable, userId: string, machineId: string): Grant[] {
	const rules = rulesFor(database, userId);
	if (rules.length === 0 || !isActiveMachine(database, machineId)) {
		return [];
	}
	const groupIds = new Set(
		database
			.select({ id: machineGroupMembers.machineGroupId })
			.from(machineGroupMembers)
			.where(eq(machineGroupMembers.machineId, machineId))
			.all()
			.map((row) => row.id)
	);
	return unionOf(rules.filter((rule) => rule.allMachines || groupIds.has(rule.machineGroupId)));
}

export function permissionsFor(database: Queryable, user: ConsoleUser, machineId: string): Grant[] {
	const fromRules = rulesGrantsFor(database, user.id, machineId);
	const own = user.role === 'admin' ? ADMIN_DEFAULTS : fromRules;
	const reach = readAiReach(database);
	return PERMISSIONS.flatMap((permission) => {
		const limit = aiLimitOf(permission);
		if (limit === undefined) {
			return own.filter((grant) => grant.permission === permission);
		}
		return aiGrant(reach, limit, own, fromRules);
	});
}

/** One AI permission: the person's own, and the rule's where rules decide; asks if either does. */
function aiGrant(
	reach: AiReach,
	limit: (typeof AI_LIMITS)[number],
	own: readonly Grant[],
	fromRules: readonly Grant[]
): Grant[] {
	const mine = own.find((grant) => grant.permission === limit.own);
	const source = aiSource(reach, limit.ai);
	if (mine === undefined || source === 'none') {
		return [];
	}
	if (source === 'own') {
		return [{ permission: limit.ai, consent: mine.consent }];
	}
	const rule = fromRules.find((grant) => grant.permission === limit.ai);
	if (rule === undefined) {
		return [];
	}
	const asks = mine.consent === 'ask' || rule.consent === 'ask';
	return [{ permission: limit.ai, consent: asks ? 'ask' : 'unattended' }];
}

/**
 * Whether BMuster can ask the person at the screen yet (SPEC-DESKTOP 8, phase 5). Until it can,
 * whatever acts on a machine under an `ask` rule is refused, never done without asking: desktops,
 * terminals, files, commands and storage (SPEC-RECHECK part B). Share links' guests do not come
 * here: by the owner's decision they connect with the machine notified (SPEC-SHARE-LINKS D1). The
 * one place that changes when consent prompts arrive.
 */
function canAskAtScreen(): boolean {
	return false;
}

/** Whether someone's grants let them do something: hold every permission it needs, unasked. */
export type Use = 'missing' | 'asks-first' | 'allowed';

/**
 * The one answer for opening something and for the check while it runs, so the two cannot
 * disagree. A permission another rule gives unattended does not ask (the union, see above).
 */
export function useOf(grants: readonly Grant[], needed: readonly Permission[]): Use {
	const held = needed.map((permission) => grants.find((grant) => grant.permission === permission));
	if (held.some((grant) => grant === undefined)) {
		return 'missing';
	}
	return held.some((grant) => grant?.consent === 'ask') && !canAskAtScreen()
		? 'asks-first'
		: 'allowed';
}

/** What someone held back by a rule that asks first is told; `where` is the machine, or several. */
export function asksFirstMessage(where: string): string {
	return `Your access to ${where} asks the person at the screen first, and BMuster cannot ask yet. Ask an admin to make the rule unattended, or wait for consent prompts.`;
}

/** Why an assistant that sees this machine may not ask to change it (M38, M59). */
export function viewingOnlyReason(
	database: Queryable,
	user: ConsoleUser,
	machine: { id: string; name: string }
): string {
	return machineIdsWith(database, user, 'run-commands').has(machine.id)
		? `${machine.name} is open to AI for viewing only. An admin can let AI ask to run commands there.`
		: `The person you act as does not hold the Run commands permission on ${machine.name}, so you cannot ask to run anything there. An admin can give it to them.`;
}

/** Those of `machineIds` where the person holds what is needed, but a rule asks first. */
export function askingFirst(
	database: Queryable,
	user: ConsoleUser,
	machineIds: readonly string[],
	needed: readonly Permission[]
): string[] {
	return machineIds.filter(
		(id) => useOf(permissionsFor(database, user, id), needed) === 'asks-first'
	);
}

/** True when the person may see the machine at all (`view`). Others get 404, not 403 (A6). */
export function canSeeMachine(database: Queryable, user: ConsoleUser, machineId: string): boolean {
	return permissionsFor(database, user, machineId).some((grant) => grant.permission === 'view');
}

/**
 * Whether any access rule lets the person see machines, even in a group that is still empty. For
 * telling an admin that someone new sees nothing yet (SPEC-ADMIN-GUIDANCE AG6), not for access.
 */
export function hasMachineAccess(
	database: Queryable,
	person: { id: string; role: ConsoleUser['role'] }
): boolean {
	return (
		person.role === 'admin' ||
		rulesFor(database, person.id).some((rule) => rule.permissions.includes('view'))
	);
}

/** Every machine the person may see (`view`): the Machines list, Activity and join-code status. */
export function visibleMachineIds(database: Queryable, user: ConsoleUser): Set<string> {
	return machineIdsWith(database, user, 'view');
}

/**
 * The machine groups a person picks from on the Machines page: `view` for its filter
 * (SPEC-ADMIN-SAFETY part 11), `run-commands` for select mode (SPEC-COMMANDS C2). Every group for
 * an admin; for a member only the groups their own rules giving `permission` name, since members
 * do not see the Groups page (A1–A3).
 */
export function machineGroupIdsFor(
	database: Queryable,
	user: ConsoleUser,
	permission: 'view' | 'run-commands'
): { kind: 'all' } | { kind: 'some'; groupIds: Set<string> } {
	switch (user.role) {
		case 'admin':
			return { kind: 'all' };
		case 'member':
			return {
				kind: 'some',
				groupIds: new Set(
					rulesFor(database, user.id)
						.filter((rule) => rule.permissions.includes(permission))
						.map((rule) => rule.machineGroupId)
				)
			};
	}
}

/**
 * Every machine on which the person holds `permission`: `view` for the Machines list,
 * `run-commands` for the Machines page's select mode (SPEC-COMMANDS C5), `ai-view` for what an AI
 * assistant may see (SPEC-MCP M37) and `ai-commands` for where it may ask to run commands (M17),
 * both within the person's own access (M58, M59), as in permissionsFor.
 */
export function machineIdsWith(
	database: Queryable,
	user: ConsoleUser,
	permission: Permission
): Set<string> {
	const limit = aiLimitOf(permission);
	if (limit === undefined) {
		return user.role === 'admin'
			? new Set(activeMachineNames(database).keys())
			: machineIdsFromRules(database, user, permission);
	}
	switch (aiSource(readAiReach(database), limit.ai)) {
		case 'none':
			return new Set();
		case 'own':
			return machineIdsWith(database, user, limit.own);
		case 'rule':
			return machineIdsFromRules(database, user, limit.ai).intersection(
				machineIdsWith(database, user, limit.own)
			);
	}
}

/** Every machine a rule of theirs gives this permission on. */
function machineIdsFromRules(
	database: Queryable,
	user: ConsoleUser,
	permission: Permission
): Set<string> {
	const active = activeMachineNames(database);
	const rules = rulesFor(database, user.id).filter((rule) => rule.permissions.includes(permission));
	if (rules.some((rule) => rule.allMachines)) {
		return new Set(active.keys());
	}
	if (rules.length === 0) {
		return new Set();
	}
	const members = database
		.select({ machineId: machineGroupMembers.machineId })
		.from(machineGroupMembers)
		.where(
			inArray(
				machineGroupMembers.machineGroupId,
				rules.map((rule) => rule.machineGroupId)
			)
		)
		.all();
	return new Set(members.map((row) => row.machineId).filter((id) => active.has(id)));
}

/**
 * True when the person may see group names and members: the Groups page is
 * admins only (A1–A3), so a member's Machines export leaves the column out.
 */
export function canSeeGroups(user: ConsoleUser): boolean {
	switch (user.role) {
		case 'admin':
			return true;
		case 'member':
			return false;
	}
}

/**
 * Which audit entries the person may read on Activity: every entry for an
 * admin; for a member only those about machines they can see (A6).
 */
export function activityScopeFor(
	database: Queryable,
	user: ConsoleUser
): { kind: 'all' } | { kind: 'machines'; machineIds: string[] } {
	switch (user.role) {
		case 'admin':
			return { kind: 'all' };
		case 'member':
			return { kind: 'machines', machineIds: [...visibleMachineIds(database, user)] };
	}
}

/**
 * Who may sign in to a machine's local page with their own code (SPEC-AGENT-LOCAL 7), in
 * userId order: admins who are not disabled. Later, whoever the access rules allow.
 */
export function localPagePeople(database: Queryable): { userId: string; name: string }[] {
	return enabledAdmins(database).map((admin) => ({ userId: admin.id, name: admin.name }));
}

/**
 * Reading agent and server logs and machine reports, making an agent verbose, and diagnostics
 * tokens (SPEC-AGENT-LOGS 4) are for admins only.
 */
export function canReadDiagnostics(user: ConsoleUser): boolean {
	switch (user.role) {
		case 'admin':
			return true;
		case 'member':
			return false;
	}
}

/**
 * Updating agents (Update now, Pin, Manage → Agent update) is admin-only (SPEC-AGENT-UPDATES U10);
 * the update badge links there only for them (U15).
 */
export function canUpdateAgents(user: ConsoleUser): boolean {
	return user.role === 'admin';
}

/** Managing the server and viewing release/update metadata is admin-only. */
export function canManageServer(user: ConsoleUser): boolean {
	return user.role === 'admin';
}

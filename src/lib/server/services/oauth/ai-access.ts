import type { AiAccessView } from '#lib/domain/mcp/mcp.ts';
import type { Queryable } from '../../database/connection.ts';
import { machineIdsWith } from '../access/access.ts';
import { readAiReach } from '../access/ai-reach.ts';
import { listMachineGroups, listUserGroups } from '../access/groups.ts';
import { listAccessRules } from '../access/rules.ts';
import { findUserById, toConsoleUser } from '../users/users.ts';
import { readMcpSettings } from './mcp-settings.ts';

/**
 * What AI assistants can reach, on Settings → AI assistants (SPEC-MCP M61): each person who may
 * connect one, with the machines it sees and may ask about as them, from the check the tools use.
 */
export function aiAccessView(database: Queryable): AiAccessView {
	const groupId = readMcpSettings(database).userGroupId;
	const group = listUserGroups(database).find((candidate) => candidate.id === groupId);
	if (group === undefined) {
		return { kind: 'no-group' };
	}
	const people = group.memberIds.flatMap((id) => {
		const row = findUserById(database, id);
		if (row?.disabledAt !== null) {
			return [];
		}
		const user = toConsoleUser(row);
		return [
			{
				userId: user.id,
				name: user.name,
				canView: machineIdsWith(database, user, 'ai-view').size,
				canAsk: machineIdsWith(database, user, 'ai-commands').size
			}
		];
	});
	const allMachines = listMachineGroups(database).find((candidate) => candidate.builtIn === 'all');
	const opensAll = listAccessRules(database).some(
		(rule) =>
			rule.userGroupId === group.id &&
			rule.machineGroupId === allMachines?.id &&
			rule.permissions.includes('ai-view')
	);
	return {
		kind: 'group',
		reach: readAiReach(database),
		people: people.sort((a, b) => a.name.localeCompare(b.name)),
		allMachinesRule: opensAll ? { kind: 'rule', groupName: group.name } : { kind: 'none' }
	};
}

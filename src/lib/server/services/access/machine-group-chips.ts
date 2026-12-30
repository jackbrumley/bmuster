import type { MachineGroupView } from '#lib/domain/access/access.ts';
import type { MachineGroupChip } from '#lib/domain/machines/machine-row.ts';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import type { Queryable } from '../../database/connection.ts';
import { machineGroupIdsFor } from './access.ts';
import { listMachineGroups } from './groups.ts';

/**
 * The machine groups a person may narrow the Machines page by, each with only the machines they
 * can see, in the Groups page's order.
 */
export function machineGroupChips(
	database: Queryable,
	user: ConsoleUser,
	permission: 'view' | 'run-commands',
	visible: ReadonlySet<string>
): (MachineGroupChip & { builtIn: MachineGroupView['builtIn'] })[] {
	const allowed = machineGroupIdsFor(database, user, permission);
	return listMachineGroups(database)
		.filter((group) => allowed.kind === 'all' || allowed.groupIds.has(group.id))
		.map((group) => ({
			id: group.id,
			name: group.name,
			builtIn: group.builtIn,
			machineIds:
				group.membership.kind === 'all-machines'
					? [...visible]
					: group.membership.machineIds.filter((id) => visible.has(id))
		}));
}

/**
 * The Machines page's group filter (SPEC-ADMIN-SAFETY part 11): the groups with a machine to
 * show, without All machines, which the page's own All groups stands for.
 */
export function filterGroupsFor(
	database: Queryable,
	user: ConsoleUser,
	visible: ReadonlySet<string>
): MachineGroupChip[] {
	return machineGroupChips(database, user, 'view', visible)
		.filter((group) => group.builtIn !== 'all' && group.machineIds.length > 0)
		.map(({ id, name, machineIds }) => ({ id, name, machineIds }));
}

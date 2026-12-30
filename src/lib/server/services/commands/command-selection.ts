import type { CommandSelection } from '#lib/domain/commands/commands.ts';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import type { Queryable } from '../../database/connection.ts';
import { machineIdsWith } from '../access/access.ts';
import { machineGroupChips } from '../access/machine-group-chips.ts';

/**
 * What the Machines page's select mode needs (SPEC-COMMANDS C1–C5): the machines the person may
 * run commands on, and the machine groups to narrow by, each with only machines they can see,
 * the built-in All machines first (C2). The browser uses it to draw tick boxes; the server
 * checks every run again (C12).
 */
export function commandSelectionFor(
	database: Queryable,
	user: ConsoleUser,
	visible: ReadonlySet<string>
): CommandSelection {
	const runnable = [...machineIdsWith(database, user, 'run-commands')].filter((id) =>
		visible.has(id)
	);
	return runnable.length === 0
		? { kind: 'none' }
		: {
				kind: 'allowed',
				runnable,
				groups: machineGroupChips(database, user, 'run-commands', visible).map(
					({ id, name, machineIds }) => ({ id, name, machineIds })
				)
			};
}

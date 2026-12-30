import { describe, expect, it } from 'vitest';
import { machinesExportQuerySchema } from '#lib/schemas/exports/exports.ts';
import { done, grantAccess } from '#tests/helpers/access.ts';
import { enrolFakeAgent, NO_RELEASES, testDatabase } from '#tests/helpers/fake-agent.ts';
import { addTestUser, NOW, PASSWORD } from '#tests/helpers/people.ts';
import { listAudit } from '../audit/audit.ts';
import { exportMachines } from '../exports/exports.ts';
import { toConsoleUser } from '../users/users.ts';
import { visibleMachineIds } from './access.ts';
import { createGroup, setGroupMembers } from './groups.ts';
import { filterGroupsFor } from './machine-group-chips.ts';

/** Hosts (2 machines) opened to Pat, Workstations (1) not, Spare (empty), and one machine in no group. */
async function setUp() {
	const database = testDatabase();
	const person = async (email: string, role: 'admin' | 'member') =>
		toConsoleUser(await addTestUser(database, { email, role, password: PASSWORD }));
	const admin = await person('ada@example.com', 'admin');
	const pat = await person('pat@example.com', 'member');
	const [host1 = '', host2 = '', desk = '', loose = ''] = Array.from(
		{ length: 4 },
		() => enrolFakeAgent(database, NOW).machineId
	);
	const { machineGroupId: hosts } = grantAccess(database, {
		adminId: admin.id,
		name: 'Hosts',
		memberIds: [pat.id],
		machineIds: [host1, host2],
		permissions: ['view'],
		consent: 'unattended'
	});
	const group = (name: string) =>
		done(createGroup(database, 'machine', admin.id, { name, description: '' }, NOW));
	const workstations = group('Workstations');
	done(setGroupMembers(database, 'machine', admin.id, workstations, [desk, host1], NOW));
	group('Spare');
	return { database, admin, pat, hosts, workstations, host1, host2, desk, loose };
}

describe('the Machines page group filter (SPEC-ADMIN-SAFETY part 11)', () => {
	it('AS16: an admin gets every group with machines, a member only the ones opened to them', async () => {
		const { database, admin, pat, hosts, workstations } = await setUp();
		const idsFor = (user: typeof admin) =>
			filterGroupsFor(database, user, visibleMachineIds(database, user)).map((group) => group.id);
		expect(idsFor(admin)).toEqual([hosts, workstations]);
		expect(idsFor(pat)).toEqual([hosts]);
	});

	it('AS16: the export holds the same machines, and a group hidden from a member gives none', async () => {
		const { database, admin, pat, hosts, workstations } = await setUp();
		const rows = (user: typeof admin, group: string) =>
			exportMachines(database, user, machinesExportQuerySchema.parse({ group }), NOW, NO_RELEASES)
				.rows.length;
		expect(rows(admin, hosts)).toBe(2);
		expect(rows(admin, workstations)).toBe(2);
		expect(rows(admin, 'none')).toBe(1);
		expect(rows(pat, hosts)).toBe(2);
		expect(rows(pat, workstations)).toBe(0);
		expect(listAudit(database, 50).map((entry) => entry.detail)).toContainEqual({
			rows: '2',
			group: 'Workstations'
		});
		// The entry for a group the member cannot see gives its id, not its name.
		expect(listAudit(database, 50).map((entry) => entry.detail)).toContainEqual({
			rows: '0',
			group: workstations
		});
	});
});

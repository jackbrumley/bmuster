import { inUseLabel } from '#lib/domain/sessions/session.ts';
import { describe, expect, it } from 'vitest';
import type { InventoryWire } from '#lib/schemas/agents/agent-protocol.ts';
import { openSocket } from '#tests/helpers/live-socket.ts';
import { osLabel } from '#lib/domain/machines/machine.ts';
import {
	SAMPLE_INVENTORY,
	enrolFakeAgent,
	testDatabase,
	NO_RELEASES
} from '#tests/helpers/fake-agent.ts';
import { machineInventory, machineStorage } from '../../database/schema.ts';
import { listAudit } from '../audit/audit.ts';
import { sessionRelay } from '../sessions/relay.ts';
import { findMachine, listMachines, removeMachine } from './machine-views.ts';

const NOW = 1_794_000_000_000;
const ADMIN_ID = crypto.randomUUID();

describe('machine status (A7, A8)', () => {
	it('is online with its live socket, whatever its last check-in (SPEC-PRESENCE P1, P13)', () => {
		const database = testDatabase();
		const { machineId } = enrolFakeAgent(database, NOW);
		const statusAt = (now: number) => findMachine(database, machineId, now, NO_RELEASES)?.status;
		expect(statusAt(NOW + 60_000)?.kind).toBe('offline');
		openSocket(database, machineId, null, NOW);
		expect(statusAt(NOW + 24 * 3_600_000)).toEqual({ kind: 'online' });
	});

	it('shows a new machine with its inventory pending, and hides removed machines', () => {
		const database = testDatabase();
		const kept = enrolFakeAgent(database, NOW);
		const removed = enrolFakeAgent(database, NOW);
		expect(findMachine(database, kept.machineId, NOW, NO_RELEASES)?.inventory).toEqual({
			kind: 'pending'
		});
		removeMachine(database, removed.machineId, ADMIN_ID, NOW);
		expect(listMachines(database, NOW, NO_RELEASES).map((machine) => machine.id)).toEqual([
			kept.machineId
		]);
		expect(findMachine(database, removed.machineId, NOW, NO_RELEASES)).toBeUndefined();
	});

	it('audits a removal with the admin who removed it, and refuses an unknown or already removed machine', () => {
		const database = testDatabase();
		const agent = enrolFakeAgent(database, NOW);
		expect(removeMachine(database, agent.machineId, ADMIN_ID, NOW + 1)).toBe(true);
		expect(listAudit(database, 1)).toMatchObject([
			{
				actorUserId: ADMIN_ID,
				kind: 'machine-removed',
				target: 'Test machine',
				detail: { hostname: 'test-host' }
			}
		]);
		expect(removeMachine(database, crypto.randomUUID(), ADMIN_ID, NOW + 2)).toBe(false);
		expect(removeMachine(database, agent.machineId, ADMIN_ID, NOW + 3)).toBe(false);
		// Enrolment and the one removal; the second attempt writes nothing.
		expect(listAudit(database, 10)).toHaveLength(2);
	});
});

describe('in use (SPEC-SESSIONS T8)', () => {
	it('shows who has a session open on the machine, until it ends', () => {
		const database = testDatabase();
		const agent = enrolFakeAgent(database, NOW);
		const sessionId = crypto.randomUUID();
		sessionRelay().start(
			{
				id: sessionId,
				machineId: agent.machineId,
				userId: ADMIN_ID,
				userName: 'Kim',
				viewer: { kind: 'user' },
				kind: 'terminal',
				shell: 'bash',
				ip: '192.0.2.1',
				openedAt: NOW
			},
			() => undefined,
			() => undefined
		);
		expect(findMachine(database, agent.machineId, NOW, NO_RELEASES)?.inUse).toEqual([
			{ kind: 'terminal', userName: 'Kim' }
		]);
		expect(listMachines(database, NOW, NO_RELEASES)[0]?.inUse).toEqual([
			{ kind: 'terminal', userName: 'Kim' }
		]);
		sessionRelay().end(sessionId, 'closed', 'done');
		expect(findMachine(database, agent.machineId, NOW, NO_RELEASES)?.inUse).toEqual([]);
	});

	it('R17: a desktop session says whether it controls, as "desktop (control) by Kim"', () => {
		const database = testDatabase();
		const agent = enrolFakeAgent(database, NOW);
		const sessionId = crypto.randomUUID();
		sessionRelay().start(
			{
				id: sessionId,
				machineId: agent.machineId,
				userId: ADMIN_ID,
				userName: 'Kim',
				viewer: { kind: 'user' },
				kind: 'desktop',
				mode: 'control',
				ip: '192.0.2.1',
				openedAt: NOW
			},
			() => undefined,
			() => undefined
		);
		const inUse = findMachine(database, agent.machineId, NOW, NO_RELEASES)?.inUse ?? [];
		expect(inUseLabel(inUse)).toBe('desktop (control) by Kim');
		expect(inUseLabel([...inUse, { kind: 'terminal', userName: 'Lee' }])).toBe(
			'desktop (control) by Kim, terminal by Lee'
		);
		sessionRelay().end(sessionId, 'closed', 'done');
	});
});

describe('D16: the operating system name of a stored inventory', () => {
	function labelOf(os: Partial<InventoryWire['os']>, display: InventoryWire['display']): string {
		const database = testDatabase();
		const { machineId } = enrolFakeAgent(database, NOW);
		const data: InventoryWire = {
			...SAMPLE_INVENTORY,
			os: { ...SAMPLE_INVENTORY.os, ...os },
			display
		};
		database
			.insert(machineInventory)
			.values({
				machineId,
				hash: 'a'.repeat(64),
				data: JSON.stringify(data),
				updatedAt: new Date(NOW)
			})
			.run();
		const machine = findMachine(database, machineId, NOW, NO_RELEASES);
		return machine === undefined ? 'no machine' : osLabel(machine);
	}

	/** What every Windows agent sends for build 14393, client or server. */
	const BUILD_14393 = {
		family: 'windows',
		name: 'Windows',
		version: '10 (14393)',
		build: '14393'
	} as const;

	function windowsDisplay(edition: string): InventoryWire['display'] {
		return {
			kind: 'windows',
			console: { kind: 'none' },
			system: {
				kind: 'reported',
				build: '14393.7000',
				edition,
				consoleSession: { kind: 'none' },
				secureDesktop: { kind: 'unknown' },
				outputs: { kind: 'read', list: [] },
				sasPolicy: { kind: 'not-set' }
			}
		};
	}

	it('names a server and a client on the same build apart, from what installed agents send', () => {
		expect(labelOf(BUILD_14393, windowsDisplay('ServerStandard'))).toBe('Windows Server 2016');
		expect(labelOf(BUILD_14393, windowsDisplay('Professional'))).toBe('Windows 10 1607');
	});

	it('does not guess for an agent too old to send the edition', () => {
		expect(labelOf(BUILD_14393, { kind: 'unreported' })).toBe('Windows (build 14393)');
	});

	it('leaves other systems as reported', () => {
		expect(labelOf({}, SAMPLE_INVENTORY.display)).toBe('Ubuntu 24.04');
	});
});

describe('disk space (SPEC-LIVE LV4)', () => {
	it('LV4: is the newest report everywhere: the list, the page and the warning say the same', () => {
		const database = testDatabase();
		const { machineId } = enrolFakeAgent(database, NOW);
		database
			.insert(machineInventory)
			.values({
				machineId,
				hash: 'a'.repeat(64),
				data: JSON.stringify(SAMPLE_INVENTORY),
				updatedAt: new Date(NOW)
			})
			.run();
		const find = () => findMachine(database, machineId, NOW, NO_RELEASES);
		const disksOf = (machine: ReturnType<typeof find>) =>
			machine?.inventory.kind === 'known' ? machine.inventory.disks : undefined;
		expect(disksOf(find())?.[0]?.usedBytes).toBe(200 * 1024 ** 3);
		expect(find()?.lowDisk).toEqual([]);

		const sizeBytes = 500 * 1024 ** 3;
		database
			.insert(machineStorage)
			.values({
				machineId,
				drives: JSON.stringify([
					{
						mount: '/',
						sizeBytes,
						freeBytes: 5 * 1024 ** 3,
						lastScan: { kind: 'none' },
						scanning: { kind: 'idle' }
					}
				]),
				reportedAt: new Date(NOW)
			})
			.run();
		expect(disksOf(find())?.[0]?.usedBytes).toBe(495 * 1024 ** 3);
		expect(find()?.lowDisk).toHaveLength(1);
		expect(disksOf(listMachines(database, NOW, NO_RELEASES)[0])).toEqual(disksOf(find()));
	});
});

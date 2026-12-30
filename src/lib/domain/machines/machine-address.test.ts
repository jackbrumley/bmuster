import { describe, expect, it } from 'vitest';
import {
	consoleAddressNote,
	localModeMachineNotes,
	type MachineAddress
} from './machine-address.ts';

const machine = (name: string, host: string | null): MachineAddress => ({ name, host });
const HERE = 'bm.example.com';
const FLEET = [machine('Desk', HERE), machine('Till', '10.0.0.5:3000')];
const PROXY = { kind: 'proxy', address: '10.0.0.2' } as const;

describe('the address machines use (SPEC-ADMIN-SAFETY part 9)', () => {
	it('AS13: names the machines on another address when the admin came through a proxy', () => {
		for (const turnOn of [true, false]) {
			const notes = localModeMachineNotes(turnOn, PROXY, HERE, FLEET);
			expect(notes).toHaveLength(1);
			expect(notes[0]).toContain('Till (10.0.0.5:3000)');
			expect(notes[0]).not.toContain('Desk');
		}
	});

	it('AS13: turning it off at the server’s own address names the machines that use it', () => {
		const direct = { kind: 'direct', host: '10.0.0.5:3000' } as const;
		const [note = ''] = localModeMachineNotes(false, direct, '10.0.0.5:3000', FLEET);
		expect(note).toContain('lose contact: Till (10.0.0.5:3000).');
	});

	it('AS13: says how many it does not know, and nothing when there is nothing to say', () => {
		expect(localModeMachineNotes(true, PROXY, HERE, [machine('Desk', HERE)])).toEqual([]);
		const [note] = localModeMachineNotes(true, PROXY, HERE, [machine('New', null)]);
		expect(note).toContain('one machine uses');
	});

	it('AS13: names ten at most', () => {
		const many = Array.from({ length: 12 }, (_, index) => machine(`M${String(index)}`, 'old'));
		expect(localModeMachineNotes(true, PROXY, HERE, many)[0]).toContain('M9 (old) and 2 more');
	});

	it('AS13: a new console address says which machines stay on another one', () => {
		expect(consoleAddressNote('https://new.example.com', [machine('Desk', HERE)])).toContain(
			`Desk (${HERE})`
		);
		expect(consoleAddressNote(`https://${HERE}`, [machine('Desk', HERE)])).toBeNull();
		expect(consoleAddressNote('https://', [machine('Desk', HERE)])).toBeNull();
	});
});

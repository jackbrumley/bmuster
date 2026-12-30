import { describe, expect, it } from 'vitest';
import { loadTimeImports, startProblems } from '../../scripts/release/windows-imports.ts';

/** The smallest program with one import table: one section, one DLL, one function. */
function program(dll: string, name: string): Buffer {
	const file = Buffer.alloc(0x400);
	const base = 0x1000;
	file.writeUInt32LE(0x40, 0x3c);
	file.write('PE\0\0', 0x40, 'latin1');
	file.writeUInt16LE(1, 0x46);
	file.writeUInt16LE(0xf0, 0x54);
	file.writeUInt16LE(0x20b, 0x58);
	file.writeUInt32LE(base, 0x58 + 120);
	const section = 0x58 + 0xf0;
	file.writeUInt32LE(0x200, section + 8);
	file.writeUInt32LE(base, section + 12);
	file.writeUInt32LE(0x200, section + 16);
	file.writeUInt32LE(0x200, section + 20);
	file.writeUInt32LE(base + 0x40, 0x200);
	file.writeUInt32LE(base + 0x80, 0x200 + 12);
	file.writeBigUInt64LE(BigInt(base + 0xc0), 0x240);
	file.write(`${dll}\0`, 0x280, 'latin1');
	file.write(`${name}\0`, 0x2c2, 'latin1');
	return file;
}

describe('what a Windows program needs to start (SPEC-OLDER-WINDOWS OW2)', () => {
	it('OW2: reads the DLLs and functions from the program', () => {
		expect(loadTimeImports(program('KERNEL32.dll', 'CreateFileW'))).toEqual([
			{ dll: 'KERNEL32.dll', names: ['CreateFileW'] }
		]);
		expect(() => loadTimeImports(Buffer.alloc(0x400))).toThrow('not a Windows program');
	});

	it('OW2: refuses the Visual C++ runtime and functions newer than Server 2016', () => {
		expect(startProblems([{ dll: 'KERNEL32.dll', names: ['CreateFileW'] }])).toEqual([]);
		expect(startProblems([{ dll: 'VCRUNTIME140.dll', names: ['memcpy'] }])).toHaveLength(1);
		expect(startProblems([{ dll: 'api-ms-win-crt-runtime-l1-1-0.dll', names: [] }])).toHaveLength(
			1
		);
		expect(startProblems(loadTimeImports(program('KERNEL32.dll', 'CreatePseudoConsole')))).toEqual([
			'CreatePseudoConsole (KERNEL32.dll) is not in Windows Server 2016'
		]);
	});
});

/**
 * Whether a Windows program starts on every Windows BMuster supports (SPEC-OLDER-WINDOWS OW2).
 * Windows refuses to start a program that names a DLL or function it does not have, and the program
 * cannot say anything about it. So the release stops when an executable names one of these at load
 * time; code that wants one looks for it while it runs (GetProcAddress).
 */

/** The Visual C++ runtime, which is not part of Windows: `+crt-static` keeps it in the program. */
const NOT_IN_WINDOWS = /^(?:vcruntime|msvcp|ucrtbase|api-ms-win-crt-)/i;

/** Functions Windows Server 2016 (build 14393) does not have, that a remote support tool may want. */
const NEWER_THAN_SERVER_2016 = new Set([
	'CreatePseudoConsole',
	'ResizePseudoConsole',
	'ClosePseudoConsole',
	'ReleasePseudoConsole',
	'SetProcessDpiAwarenessContext',
	'SetThreadDpiHostingBehavior',
	'VirtualAlloc2',
	'MapViewOfFile3',
	'GetTempPath2W',
	'CreateSyntheticPointerDevice',
	'InjectSyntheticPointerInput'
]);

export type Import = { dll: string; names: string[] };

/** The functions a 64-bit Windows program needs before it can start. */
export function loadTimeImports(program: Buffer): Import[] {
	const pe = program.readUInt32LE(0x3c);
	if (program.toString('latin1', pe, pe + 4) !== 'PE\0\0') {
		throw new Error('not a Windows program');
	}
	const optional = pe + 24;
	if (program.readUInt16LE(optional) !== 0x20b) {
		throw new Error('not a 64-bit Windows program');
	}
	const sectionsAt = optional + program.readUInt16LE(pe + 20);
	const sections = Array.from({ length: program.readUInt16LE(pe + 6) }, (_, index) => {
		const at = sectionsAt + index * 40;
		return {
			size: Math.max(program.readUInt32LE(at + 8), program.readUInt32LE(at + 16)),
			address: program.readUInt32LE(at + 12),
			file: program.readUInt32LE(at + 20)
		};
	});
	const offset = (address: number): number => {
		const section = sections.find(
			(one) => address >= one.address && address < one.address + one.size
		);
		if (section === undefined) {
			throw new Error('an address in the program is outside its sections');
		}
		return address - section.address + section.file;
	};
	const text = (address: number): string => {
		const start = offset(address);
		return program.toString('latin1', start, program.indexOf(0, start));
	};
	const table = program.readUInt32LE(optional + 112 + 8);
	const found: Import[] = [];
	if (table === 0) {
		return found;
	}
	for (let at = offset(table); program.readUInt32LE(at + 12) !== 0; at += 20) {
		const names: string[] = [];
		// Some linkers leave the first table out; the second holds the same until the program starts.
		const first = program.readUInt32LE(at);
		const lookup = first === 0 ? program.readUInt32LE(at + 16) : first;
		for (let entry = offset(lookup); ; entry += 8) {
			const value = program.readBigUInt64LE(entry);
			if (value === 0n) {
				break;
			}
			// The top bit marks an import by number, which has no name.
			if (value >> 63n === 0n) {
				names.push(text(Number(value) + 2));
			}
		}
		found.push({ dll: text(program.readUInt32LE(at + 12)), names });
	}
	return found;
}

/** What would stop the program from starting, one line each; none when it is fine. */
export function startProblems(imports: readonly Import[]): string[] {
	return imports.flatMap(({ dll, names }) =>
		NOT_IN_WINDOWS.test(dll)
			? [`${dll} is not part of Windows`]
			: names
					.filter((name) => NEWER_THAN_SERVER_2016.has(name))
					.map((name) => `${name} (${dll}) is not in Windows Server 2016`)
	);
}

/**
 * node scripts/windows-start-check.ts <program.exe>...
 *
 * Fails when a Windows program needs something Windows Server 2016 does not have before it can
 * start (SPEC-OLDER-WINDOWS OW2). The release workflow runs it on every Windows build.
 */
import { readFileSync } from 'node:fs';
import { loadTimeImports, startProblems } from './release/windows-imports.ts';

const files = process.argv.slice(2);
if (files.length === 0) {
	console.error('usage: node scripts/windows-start-check.ts <program.exe>...');
	process.exit(2);
}
for (const file of files) {
	const imports = loadTimeImports(readFileSync(file));
	const problems = startProblems(imports);
	for (const problem of problems) {
		console.error(`${file}: ${problem}`);
		process.exitCode = 1;
	}
	if (problems.length === 0) {
		console.log(`${file}: starts on Windows Server 2016 and later (${imports.length} DLLs)`);
	}
}

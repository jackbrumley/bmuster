import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import ts from 'typescript';
import { repoPath, walkFiles } from './fs.ts';
import type { Report } from './report.ts';
import { SourceFile } from './source-file.ts';

/** drizzle-kit reads every table from one module, so this one gathers them. */
const TABLES_MODULE = 'src/lib/server/database/schema.ts';

const ROOTS = ['src', 'tests', 'scripts'] as const;
const SCANNED_EXTENSIONS: ReadonlySet<string> = new Set(['.ts', '.js', '.mjs', '.svelte']);

/** Names a module's import statements bring in. */
function importedNames(source: ts.SourceFile): Set<string> {
	const names = new Set<string>();
	for (const statement of source.statements) {
		if (!ts.isImportDeclaration(statement)) continue;
		const clause = statement.importClause;
		if (clause?.name !== undefined) names.add(clause.name.text);
		const bindings = clause?.namedBindings;
		if (bindings === undefined) continue;
		if (ts.isNamespaceImport(bindings)) names.add(bindings.name.text);
		else for (const element of bindings.elements) names.add(element.name.text);
	}
	return names;
}

/**
 * Offsets of the statements that pass on another module's exports: `export …
 * from`, types included, and an imported name exported again.
 */
function findReExports(fileName: string, text: string): number[] {
	const source = ts.createSourceFile(
		fileName,
		text,
		ts.ScriptTarget.Latest,
		true,
		ts.ScriptKind.TS
	);
	const imported = importedNames(source);
	const passesOn = (statement: ts.Statement): boolean => {
		if (ts.isExportAssignment(statement)) {
			return ts.isIdentifier(statement.expression) && imported.has(statement.expression.text);
		}
		if (!ts.isExportDeclaration(statement)) return false;
		if (statement.moduleSpecifier !== undefined) return true;
		const clause = statement.exportClause;
		return (
			clause !== undefined &&
			ts.isNamedExports(clause) &&
			clause.elements.some((element) => imported.has((element.propertyName ?? element.name).text))
		);
	};
	return source.statements.filter(passesOn).map((statement) => statement.getStart(source));
}

/** `re-export-forbidden`: every name is imported from the module that declares it (AGENTS.md §10). */
export async function verifyNoReExports(workspaceRoot: string, report: Report): Promise<void> {
	for (const root of ROOTS) {
		const paths = await walkFiles(join(workspaceRoot, root), { extensions: SCANNED_EXTENSIONS });
		for (const path of paths) {
			const relPath = repoPath(workspaceRoot, path);
			if (relPath === TABLES_MODULE) continue;
			const file = new SourceFile(relPath, await readFile(path, 'utf8'));
			const script = file.isSvelte ? file.scriptText() : file.content;
			if (script === null) continue; // Reported by svelte-parse-error.
			for (const position of findReExports(relPath, script)) {
				report(
					're-export-forbidden',
					relPath,
					`Line ${file.lineAt(position)}: passes on another module's export. Import the name from the module that declares it.`
				);
			}
		}
	}
}

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { repoPath, walkFiles } from './fs.ts';
import type { Report } from './report.ts';

const MIGRATIONS_FOLDER = 'src/lib/server/database/migrations';

/** Comments and quoted text: a string, or an identifier in `…`, "…" or […]. */
const COMMENT_OR_QUOTED =
	/--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]/g;

/**
 * Statements that lose rows, tables or columns, or rename what the running
 * version still reads. `ON DELETE` clauses, DROP INDEX and DROP TRIGGER lose
 * no data, and UPDATE is how a backfill works, so none of those match.
 */
const DESTRUCTIVE_STATEMENTS: readonly (readonly [string, RegExp])[] = [
	['DROP TABLE', /^DROP\s+TABLE\b/i],
	['TRUNCATE', /^TRUNCATE\b/i],
	['DELETE FROM', /^(?:WITH\b[\s\S]*\b)?DELETE\s+FROM\b/i],
	['ALTER TABLE … DROP', /^ALTER\s+TABLE\s+\w+\s*(?:\.\s*\w+\s*)?\bDROP\b/i],
	['ALTER TABLE … RENAME', /^ALTER\s+TABLE\s+\w+\s*(?:\.\s*\w+\s*)?\bRENAME\b/i],
	[
		'REPLACE (it deletes the row it conflicts with)',
		/^(?:WITH\b[\s\S]*\b)?(?:REPLACE\s+INTO|(?:INSERT|UPDATE)\s+OR\s+REPLACE)\b/i
	]
];

/** The SQL with comments blanked and quoted text turned into plain words; offsets and lines kept. */
function maskSql(sql: string): string {
	return sql.replace(COMMENT_OR_QUOTED, (text) =>
		text.startsWith('--') || text.startsWith('/*')
			? text.replace(/[^\n]/g, ' ')
			: ` ${text.slice(1, -1).replace(/[^\n]/g, 'q')} `
	);
}

/** Each destructive statement in a migration, with its one-based line. */
function findDestructiveStatements(sql: string): { line: number; what: string }[] {
	const masked = maskSql(sql);
	const found: { line: number; what: string }[] = [];
	let inTrigger = false;
	for (const match of masked.matchAll(/[^;]+/g)) {
		const statement = match[0].trimStart();
		// A trigger's body runs later, on the rows the app changes, not when the migration does.
		if (inTrigger) {
			inTrigger = !/^END\b/i.test(statement);
			continue;
		}
		inTrigger = /^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i.test(statement);
		const what = DESTRUCTIVE_STATEMENTS.find(([, pattern]) => pattern.test(statement));
		if (what !== undefined) {
			const start = match.index + match[0].length - statement.length;
			found.push({ line: masked.slice(0, start).split('\n').length, what: what[0] });
		}
	}
	return found;
}

/** `destructive-migration-forbidden`: migrations only add (AGENTS.md §3). */
export async function verifyMigrationsAdditive(
	workspaceRoot: string,
	report: Report
): Promise<void> {
	const paths = await walkFiles(join(workspaceRoot, MIGRATIONS_FOLDER), {
		extensions: new Set(['.sql'])
	});
	for (const path of paths) {
		for (const { line, what } of findDestructiveStatements(await readFile(path, 'utf8'))) {
			report(
				'destructive-migration-forbidden',
				repoPath(workspaceRoot, path),
				`Line ${line}: ${what} loses or renames data. Migrations run by themselves at server start and only add.`
			);
		}
	}
}

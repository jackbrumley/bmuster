import { findImports } from './imports.ts';
import type { Report } from './report.ts';
import { resolveLocalImport } from './server-boundary.ts';
import type { SourceFile } from './source-file.ts';

/**
 * `import-cycle-forbidden` (AGENTS.md §6), decided on runtime imports.
 *
 * The harm of a cycle happens while modules load: one of them runs before the
 * module it needs has finished, and reads an uninitialised binding. So:
 *
 * - `import type` and `export type … from` do not count. They are erased, so
 *   two modules may share types both ways. (`import { type A }` would leave a
 *   real, empty import behind, but lint's no-import-type-side-effects already
 *   refuses it.)
 * - A side-effect import and an `export … from` count: both load the module.
 * - A literal dynamic `import()` counts. It usually runs later, but awaited at
 *   the top level of a cycle it never settles, and the modules still cannot
 *   stand without each other.
 * - A module importing itself does not count: that is how a Svelte 5
 *   component draws a tree, and it waits for no other module.
 */
function runtimeImports(files: readonly SourceFile[]): Map<string, readonly string[]> {
	const known = new Set(files.map((file) => file.relPath));
	return new Map(
		files.map((file) => {
			const targets = findImports(file.relPath, file.scriptText() ?? '')
				.filter(({ typeOnly }) => !typeOnly)
				.map(({ specifier }) => resolveLocalImport(file.relPath, specifier))
				.filter((target) => target !== null)
				.filter((target) => target !== file.relPath && known.has(target));
			return [file.relPath, [...new Set(targets)]];
		})
	);
}

/** The shortest way from a module back to itself, both ends included, or null. */
function shortestCycle(
	start: string,
	graph: ReadonlyMap<string, readonly string[]>
): string[] | null {
	const cameFrom = new Map<string, string>();
	const queue = [start];
	for (const current of queue) {
		for (const next of graph.get(current) ?? []) {
			if (next === start) {
				const path = [current];
				for (let at = cameFrom.get(current); at !== undefined; at = cameFrom.get(at)) {
					path.unshift(at);
				}
				return [...path, start];
			}
			if (!cameFrom.has(next)) {
				cameFrom.set(next, current);
				queue.push(next);
			}
		}
	}
	return null;
}

/** Reports each cycle once, against its alphabetically first module. */
export function verifyNoImportCycles(files: readonly SourceFile[], report: Report): void {
	const graph = runtimeImports(files);
	const reported = new Set<string>();
	for (const start of [...graph.keys()].sort()) {
		if (reported.has(start)) continue;
		const cycle = shortestCycle(start, graph);
		if (cycle === null) continue;
		for (const path of cycle) reported.add(path);
		report('import-cycle-forbidden', start, `Imports itself through ${cycle.join(' -> ')}`);
	}
}

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { findImports } from './imports.ts';
import type { Report } from './report.ts';
import type { SourceFile } from './source-file.ts';

const ICON_PACKAGE = '@tabler/icons-svelte-runes';

/** `icon` or `icons` as a word of the package name, or a set whose name does not say it. */
const ICON_PACKAGE_NAME =
	/(?:^|[@/-])icons?(?:$|[/-])|lucide|fontawesome|fortawesome|heroicons|phosphor|iconify|feather|material-symbols|octicons|boxicons|remixicon|ionicons/;

/** One full version, or an alias to one (`npm:name@1.2.3`): no range, tag or URL. */
const EXACT_VERSION = /^(?:npm:(?:@[^@/]+\/)?[^@/]+@)?\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/;

const versions = z.record(z.string(), z.string()).default({});
const manifestSchema = z.object({
	dependencies: versions,
	devDependencies: versions,
	optionalDependencies: versions
});

function isOtherIconPackage(name: string): boolean {
	return name !== ICON_PACKAGE && ICON_PACKAGE_NAME.test(name);
}

/** The package a specifier names, or null for a local, aliased, virtual or built-in module. */
function packageOf(specifier: string): string | null {
	if (/^(?:[./#$]|node:)/.test(specifier)) return null;
	return specifier
		.split('/')
		.slice(0, specifier.startsWith('@') ? 2 : 1)
		.join('/');
}

/** `icon-package-forbidden` in a source file: a type-only import draws nothing, so it is left alone. */
export function checkIconImports(file: SourceFile, report: Report): void {
	for (const { specifier, typeOnly, position } of findImports(
		file.relPath,
		file.scriptText() ?? ''
	)) {
		const name = packageOf(specifier);
		if (typeOnly || name === null || !isOtherIconPackage(name)) continue;
		report(
			'icon-package-forbidden',
			file.relPath,
			`Line ${file.lineAt(position)}: imports ${specifier}; icons come from ${ICON_PACKAGE} only.`
		);
	}
}

/** `exact-dependency-version-required` and `icon-package-forbidden` in package.json. */
export async function verifyDependencies(workspaceRoot: string, report: Report): Promise<void> {
	const text = await readFile(join(workspaceRoot, 'package.json'), 'utf8');
	const manifest = manifestSchema.parse(JSON.parse(text));
	for (const [group, packages] of Object.entries(manifest)) {
		for (const [name, version] of Object.entries(packages)) {
			if (!EXACT_VERSION.test(version)) {
				report(
					'exact-dependency-version-required',
					'package.json',
					`${group} lists ${name} as "${version}", which is not one exact version`
				);
			}
			if (isOtherIconPackage(name)) {
				report(
					'icon-package-forbidden',
					'package.json',
					`${group} lists ${name}; icons come from ${ICON_PACKAGE} only.`
				);
			}
		}
	}
}

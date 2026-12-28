/**
 * Fixtures for what may import what, and what a migration and package.json
 * may hold: import cycles, foundation areas, re-exports, route size,
 * destructive SQL, exact versions and the one icon package.
 */
import { checkRouteServerFileSize } from '../../../../scripts/hygiene/file-layout.ts';
import { verifyNoImportCycles } from '../../../../scripts/hygiene/import-cycles.ts';
import { verifyMigrationsAdditive } from '../../../../scripts/hygiene/migrations.ts';
import { checkIconImports, verifyDependencies } from '../../../../scripts/hygiene/packages.ts';
import { verifyNoReExports } from '../../../../scripts/hygiene/re-exports.ts';
import { checkServerImports } from '../../../../scripts/hygiene/server-boundary.ts';
import { file, inWorkspace, reported, type RuleFixture } from './harness.ts';

const cycles = (sources: Readonly<Record<string, string>>) => () =>
	reported((reporter) => {
		const files = Object.entries(sources).map(([path, content]) => file(path, content));
		verifyNoImportCycles(files, reporter.violation);
	});

const serverImport = (relPath: string, content: string) => () =>
	reported((reporter) => {
		checkServerImports(file(relPath, content), reporter.violation);
	});

const routeSize = (relPath: string, lines: number) => () =>
	reported((reporter) => {
		checkRouteServerFileSize(file(relPath, 'x;\n'.repeat(lines)), reporter);
	});

const migration = (sql: string) => () =>
	inWorkspace(
		{ 'src/lib/server/database/migrations/0001_example.sql': sql },
		{ git: false },
		(root, reporter) => verifyMigrationsAdditive(root, reporter.violation)
	);

const reExport = (relPath: string, content: string) => () =>
	inWorkspace({ [relPath]: content }, { git: false }, (root, reporter) =>
		verifyNoReExports(root, reporter.violation)
	);

const manifest = (content: Readonly<Record<string, Readonly<Record<string, string>>>>) => () =>
	inWorkspace({ 'package.json': JSON.stringify(content) }, { git: false }, (root, reporter) =>
		verifyDependencies(root, reporter.violation)
	);

const iconImport = (content: string) => () =>
	reported((reporter) => {
		checkIconImports(file('src/lib/ui/example.svelte', content), reporter.violation);
	});

const A = 'src/lib/utils/a.ts';
const B = 'src/lib/utils/b.ts';
const C = 'src/lib/utils/c.svelte.ts';
const TREE = 'src/lib/ui/tree.svelte';
const SETTINGS = 'src/lib/server/services/settings/settings.ts';
const AUDIT = 'src/lib/server/services/audit/audit.ts';
const SMALL_ROUTE = 'src/routes/api/machines/+server.ts';

export const boundaryFixtures: readonly RuleFixture[] = [
	{
		rule: 'import-cycle-forbidden',
		bad: cycles({
			[A]: "import { b } from './b.ts';",
			[B]: "import { a } from '#lib/utils/a.ts';"
		}),
		good: cycles({
			[A]: "import { b } from './b.ts';",
			[B]: "import type { A } from './a.ts';\n// import { a } from './a.ts';\nconst text = \"import { a } from './a.ts'\";"
		})
	},
	{
		// Through a third module, by a side effect, a re-export and a dynamic import.
		rule: 'import-cycle-forbidden',
		bad: cycles({
			[A]: "import './b.ts';",
			[B]: "export { c } from './c.svelte.ts';",
			[C]: "await import('./a.ts');"
		}),
		good: cycles({
			[A]: "import './b.ts';\nimport './c.svelte.ts';",
			[B]: "import './c.svelte.ts';",
			[C]: "export type { A } from './a.ts';"
		})
	},
	{
		// A component may draw itself; two components may not need each other.
		rule: 'import-cycle-forbidden',
		bad: cycles({
			[TREE]: '<script lang="ts">\n\timport Leaf from \'./leaf.svelte\';\n</script>\n<Leaf />',
			'src/lib/ui/leaf.svelte':
				'<script lang="ts">\n\timport Tree from \'./tree.svelte\';\n</script>\n<Tree />'
		}),
		good: cycles({
			[TREE]: '<script lang="ts">\n\timport Tree from \'./tree.svelte\';\n</script>\n<Tree />'
		})
	},
	{
		rule: 'foundation-imports-feature-forbidden',
		bad: serverImport(SETTINGS, "import { findUserById } from '../users/users.ts';"),
		good: serverImport(
			SETTINGS,
			"import { recordAudit } from '../audit/audit.ts';\nimport { settings } from '../../database/schema.ts';\n// import { findUserById } from '../users/users.ts';"
		)
	},
	{
		rule: 'foundation-imports-feature-forbidden',
		bad: serverImport(AUDIT, "import { live } from '#lib/server/services/live/live.ts';"),
		good: serverImport(AUDIT, "import type { Live } from '#lib/server/services/live/live.ts';")
	},
	{
		// Feature areas import the foundation, never the other way; tests set up what they need.
		rule: 'foundation-imports-feature-forbidden',
		bad: serverImport(SETTINGS, "export { findUserById } from '../users/users.ts';"),
		good: serverImport(
			'src/lib/server/services/settings/settings.test.ts',
			"import { createUser } from '../users/users.ts';"
		)
	},
	{
		rule: 'route-server-file-size',
		bad: routeSize(SMALL_ROUTE, 200),
		good: routeSize(SMALL_ROUTE, 199)
	},
	{
		rule: 'route-server-file-size',
		bad: routeSize('src/routes/login/+page.server.ts', 200),
		good: routeSize('src/routes/login/+page.svelte', 200)
	},
	{
		rule: 'route-server-file-size',
		bad: routeSize('src/routes/api/groups.server.ts', 200),
		good: routeSize('src/routes/api/groups.server.test.ts', 200)
	},
	{
		rule: 'destructive-migration-forbidden',
		bad: migration('CREATE TABLE `a` (`id` text);--> statement-breakpoint\nDROP TABLE `users`;'),
		good: migration(
			"-- DROP TABLE users;\n/* DELETE FROM users; */\nCREATE TABLE `a` (`id` text REFERENCES `b`(`id`) ON DELETE cascade);--> statement-breakpoint\nUPDATE `a` SET `note` = 'x; DROP TABLE users; it''s; DELETE FROM users;';\nDROP INDEX `a_idx`;"
		)
	},
	...[
		['ALTER TABLE `a` DROP COLUMN `b`;', 'ALTER TABLE `a` ADD `drop` text;'],
		['alter table a\n\trename column b to c;', 'ALTER TABLE a ADD COLUMN rename text;'],
		['DELETE FROM `a` WHERE `b` = 1;', 'UPDATE `a` SET `b` = 1;'],
		[
			'WITH old AS (SELECT 1) DELETE FROM a;',
			'WITH old AS (SELECT 1) INSERT INTO a SELECT * FROM old;'
		],
		[
			'INSERT OR REPLACE INTO a VALUES (1);',
			'INSERT INTO a VALUES (1) ON CONFLICT DO UPDATE SET b = 1;'
		],
		['TRUNCATE a;', 'CREATE TABLE truncate_log (id text);'],
		[
			'CREATE TRIGGER t AFTER INSERT ON a BEGIN SELECT 1; END;\nDROP TABLE a;',
			'CREATE TRIGGER t AFTER INSERT ON a BEGIN UPDATE a SET b = 1; DELETE FROM c; END;'
		]
	].map(([bad = '', good = '']): RuleFixture => ({
		rule: 'destructive-migration-forbidden',
		bad: migration(bad),
		good: migration(good)
	})),
	{
		rule: 're-export-forbidden',
		bad: reExport(A, "export { b } from './b.ts';"),
		good: reExport(
			'src/lib/server/database/schema.ts',
			"export { users } from './schema/users.ts';"
		)
	},
	{
		rule: 're-export-forbidden',
		bad: reExport('tests/helpers/all.ts', "export * from './seed.ts';"),
		good: reExport(
			'tests/helpers/all.ts',
			"// export * from './seed.ts';\nexport const text = \"export * from './seed.ts'\";"
		)
	},
	{
		// An imported name exported again is the same facade in two steps.
		rule: 're-export-forbidden',
		bad: reExport(A, "import { b as c } from './b.ts';\nexport { c as b };"),
		good: reExport(A, "import { b } from './b.ts';\nconst c = b + 1;\nexport { c };")
	},
	{
		rule: 're-export-forbidden',
		bad: reExport(A, "export type { B } from './b.ts';"),
		good: reExport(A, "import type { B } from './b.ts';\nexport type A = B | null;")
	},
	{
		rule: 'exact-dependency-version-required',
		bad: manifest({ dependencies: { zod: '^4.6.7' } }),
		good: manifest({
			dependencies: { zod: '4.6.7' },
			devDependencies: { vite: '8.0.0-beta.1', old: 'npm:@scope/vite@7.0.0' },
			engines: { node: '>=26' }
		})
	},
	...['~4.6.7', '4.6', 'latest', '*', 'github:colinhacks/zod', 'npm:zod@^4.6.7'].map(
		(version): RuleFixture => ({
			rule: 'exact-dependency-version-required',
			bad: manifest({ devDependencies: { zod: version } }),
			good: manifest({ devDependencies: { zod: '4.6.7' } })
		})
	),
	{
		rule: 'icon-package-forbidden',
		bad: iconImport("<script>\n\timport { Home } from 'lucide-svelte';\n</script>"),
		good: iconImport(
			"<script>\n\timport IconHome from '@tabler/icons-svelte-runes/icons/home';\n\timport OsIcon from '#lib/ui/os-icon.svelte';\n\t// import { Home } from 'lucide-svelte';\n</script>\n<p>import 'lucide-svelte'</p>"
		)
	},
	{
		rule: 'icon-package-forbidden',
		bad: manifest({ devDependencies: { '@tabler/icons-svelte': '3.49.0' } }),
		good: manifest({ devDependencies: { '@tabler/icons-svelte-runes': '3.49.0' } })
	}
];

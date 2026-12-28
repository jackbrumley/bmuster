import prettier from 'eslint-config-prettier';
import path from 'node:path';
import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import { defineConfig, includeIgnoreFile } from 'eslint/config';
import globals from 'globals';
import ts from 'typescript-eslint';

const gitignorePath = path.resolve(import.meta.dirname, '.gitignore');

export default defineConfig(
	includeIgnoreFile(gitignorePath),
	{
		// Drizzle migrations are generated, not written.
		ignores: ['src/lib/server/database/migrations/**', 'static/**']
	},
	js.configs.recommended,
	ts.configs.strictTypeChecked,
	ts.configs.stylisticTypeChecked,
	svelte.configs.recommended,
	prettier,
	svelte.configs.prettier,
	{
		languageOptions: {
			globals: { ...globals.browser, ...globals.node },
			parserOptions: {
				projectService: true,
				extraFileExtensions: ['.svelte'],
				tsconfigRootDir: import.meta.dirname
			}
		},
		linterOptions: {
			// Lint bypass comments are not allowed at all (AGENTS.md).
			noInlineConfig: true,
			reportUnusedDisableDirectives: 'error'
		},
		rules: {
			// typescript-eslint recommend leaving no-undef off for TypeScript.
			'no-undef': 'off',
			'@typescript-eslint/no-explicit-any': 'error',
			'@typescript-eslint/no-unused-vars': [
				'error',
				{ argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }
			],
			'@typescript-eslint/ban-ts-comment': [
				'error',
				{ 'ts-expect-error': true, 'ts-ignore': true, 'ts-nocheck': true, 'ts-check': false }
			],
			'@typescript-eslint/consistent-type-imports': 'error',
			'@typescript-eslint/consistent-type-definitions': 'off',
			// App.Locals and friends are interfaces in SvelteKit's App namespace.
			'@typescript-eslint/no-empty-object-type': [
				'error',
				{ allowInterfaces: 'with-single-extends' }
			],
			'@typescript-eslint/no-extraneous-class': ['error', { allowStaticOnly: true }],
			'@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
			// Conditions say exactly what they test: no truthiness checks.
			'@typescript-eslint/strict-boolean-expressions': [
				'error',
				{ allowString: false, allowNumber: false, allowNullableObject: false }
			],
			// A switch on a plain string or number needs a default; one on a union must not have a needless one.
			'@typescript-eslint/switch-exhaustiveness-check': [
				'error',
				{ requireDefaultForNonUnion: true, allowDefaultCaseForExhaustiveSwitch: false }
			],
			'@typescript-eslint/consistent-type-exports': 'error',
			'@typescript-eslint/default-param-last': 'error',
			// Property style, so parameter types are checked strictly (methods are bivariant).
			'@typescript-eslint/method-signature-style': 'error',
			'@typescript-eslint/no-import-type-side-effects': 'error',
			'@typescript-eslint/no-invalid-this': 'error',
			'@typescript-eslint/no-shadow': 'error',
			'@typescript-eslint/no-unnecessary-qualifier': 'error',
			'@typescript-eslint/no-unsafe-type-assertion': 'error',
			'@typescript-eslint/no-unused-private-class-members': 'error',
			'@typescript-eslint/no-useless-empty-export': 'error',
			'@typescript-eslint/prefer-readonly': 'error',
			'@typescript-eslint/require-array-sort-compare': 'error',
			'@typescript-eslint/strict-void-return': 'error',
			curly: ['error', 'multi-line'],
			'default-case-last': 'error',
			'grouped-accessor-pairs': 'error',
			'guard-for-in': 'error',
			'logical-assignment-operators': ['error', 'always', { enforceForIfStatements: true }],
			'max-depth': ['error', 5],
			'no-alert': 'error',
			'no-caller': 'error',
			'no-constructor-return': 'error',
			'no-duplicate-imports': ['error', { allowSeparateTypeImports: true }],
			'no-else-return': ['error', { allowElseIf: false }],
			'no-eval': 'error',
			'no-extend-native': 'error',
			'no-extra-bind': 'error',
			'no-implicit-coercion': 'error',
			'no-labels': 'error',
			'no-lone-blocks': 'error',
			'no-lonely-if': 'error',
			'no-multi-assign': 'error',
			'no-new-func': 'error',
			'no-new-wrappers': 'error',
			'no-object-constructor': 'error',
			'no-param-reassign': 'error',
			'no-promise-executor-return': 'error',
			'no-proto': 'error',
			'no-self-compare': 'error',
			'no-sequences': 'error',
			'no-unneeded-ternary': 'error',
			'no-unreachable-loop': 'error',
			'no-useless-call': 'error',
			'no-useless-computed-key': 'error',
			'no-useless-concat': 'error',
			'no-useless-rename': 'error',
			'no-useless-return': 'error',
			'no-var': 'error',
			'no-warning-comments': 'error',
			'object-shorthand': 'error',
			'one-var': ['error', 'never'],
			'operator-assignment': 'error',
			'prefer-arrow-callback': 'error',
			'prefer-exponentiation-operator': 'error',
			'prefer-object-has-own': 'error',
			'prefer-object-spread': 'error',
			'prefer-regex-literals': 'error',
			'prefer-rest-params': 'error',
			'prefer-spread': 'error',
			'prefer-template': 'error',
			radix: 'error',
			'symbol-description': 'error',
			yoda: 'error',
			'svelte/derived-has-same-inputs-outputs': 'error',
			'svelte/no-bind-value-on-checkable-inputs': 'error',
			'svelte/no-nested-style-tag': 'error',
			'svelte/no-top-level-browser-globals': 'error',
			'svelte/prefer-attribute-interpolation': 'error',
			'svelte/prefer-class-directive': 'error',
			// The core prefer-const covers .ts files only and misreads $props(); this one knows runes.
			'svelte/prefer-const': 'error',
			'svelte/prefer-derived-over-derived-by': 'error',
			'svelte/prefer-style-directive': 'error',
			'svelte/require-optimized-style-attribute': 'error',
			'svelte/shorthand-attribute': 'error',
			'svelte/shorthand-directive': 'error',
			'svelte/valid-style-parse': 'error',
			// `{...} as T` hides missing fields; build typed values instead.
			'@typescript-eslint/consistent-type-assertions': [
				'error',
				{ assertionStyle: 'as', objectLiteralTypeAssertions: 'never' }
			],
			eqeqeq: ['error', 'always'],
			'no-console': 'error',
			'svelte/block-lang': ['error', { script: 'ts' }],
			'svelte/button-has-type': 'error',
			'svelte/no-target-blank': 'error',
			'svelte/no-dom-manipulating': 'error',
			'svelte/require-each-key': 'error',
			'svelte/no-at-html-tags': 'error'
		}
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts'],
		languageOptions: { parserOptions: { parser: ts.parser } }
	},
	{
		// Command-line scripts report to the terminal (AGENTS.md §7).
		files: ['scripts/**'],
		rules: { 'no-console': 'off' }
	},
	{
		// Tests build partial fakes and pass short callbacks; application code may not.
		files: ['**/*.test.ts', 'tests/**'],
		rules: {
			'@typescript-eslint/no-unsafe-type-assertion': 'off',
			'@typescript-eslint/strict-void-return': 'off'
		}
	},
	{
		// Queries belong in the services (AGENTS.md §6).
		files: ['src/routes/**'],
		rules: {
			'no-restricted-imports': [
				'error',
				{
					patterns: [
						{
							regex: '^(drizzle-orm|better-sqlite3)',
							message: 'No SQL in routes: call a service (AGENTS.md §6).'
						}
					]
				}
			]
		}
	},
	{
		files: ['**/*.js'],
		...ts.configs.disableTypeChecked
	}
);

import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import basicSsl from '@vitejs/plugin-basic-ssl';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import { CSP_DIRECTIVES } from './src/lib/server/hooks/content-security-policy.ts';
import { VERSION_POLL_MS } from './src/lib/utils/app-version.ts';
import { webSockets } from './src/lib/server/sockets/vite-plugin.ts';

const packageJson: unknown = JSON.parse(readFileSync('package.json', 'utf8'));
if (
	typeof packageJson !== 'object' ||
	packageJson === null ||
	!('version' in packageJson) ||
	typeof packageJson.version !== 'string'
) {
	throw new Error('package.json has no version');
}
const version = packageJson.version;

export default defineConfig(({ command, mode }) => ({
	define: {
		// Shown at the bottom of the sidebar.
		__BMUSTER_VERSION__: JSON.stringify(version)
	},
	plugins: [
		sveltekit({
			compilerOptions: {
				// Runes everywhere in our code; libraries keep their own mode.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: adapter(),
			// Cross-site protection is BMuster's own origin hook (SPEC-SIGN-IN S8,
			// src/lib/server/hooks/origin-check.ts): stricter than SvelteKit's, since it
			// refuses every cross-origin or origin-less write, JSON included, not only
			// form posts. SvelteKit's check runs in production only and would refuse
			// the form-encoded OAuth token requests AI assistants send with no Origin
			// (SPEC-MCP), which the hook deliberately leaves to those endpoints' guards.
			csrf: { trustedOrigins: ['*'] },
			// The Content-Security-Policy of every page, with a nonce for SvelteKit's own inline
			// script (SPEC-SIGN-IN S20); the security headers hook sends it on other responses.
			csp: { mode: 'auto', directives: CSP_DIRECTIVES },
			// A tab left open across a server update learns of the new version within a
			// minute, so its next navigation loads the whole page instead of asking for
			// code chunks the new build no longer has (SPEC-SERVER-UPDATES SU17).
			version: { pollInterval: VERSION_POLL_MS }
		}),
		// Attaches the socket routes (agents' live sockets) to the dev server.
		webSockets(),
		// `npm run dev` serves HTTPS with a self-signed certificate, so phones on
		// the local network get a secure context (clipboard, WebCodecs). Only for
		// `vite dev`: builds, previews and Vitest stay on plain HTTP.
		...(command === 'serve' && mode !== 'test' ? [basicSsl()] : [])
	],
	server: {
		// Exposes the dev server on the local network for phone testing:
		// https://<this machine's LAN address>:5173
		host: true
	},
	test: {
		expect: { requireAssertions: true },
		// Every test starts clean: spies restored, stubbed env and globals put back.
		restoreMocks: true,
		unstubEnvs: true,
		unstubGlobals: true,
		// A focused test (`it.only`) fails the run here too, not only when CI is set.
		allowOnly: false,
		projects: [
			{
				extends: './vite.config.ts',
				test: {
					name: 'ui',
					browser: {
						enabled: true,
						provider: playwright(),
						instances: [{ browser: 'chromium', headless: true }],
						commands: {
							// Lets a test see a component as someone who asked for reduced motion does.
							emulateReducedMotion: async ({ page }, reduce: boolean) => {
								await page.emulateMedia({ reducedMotion: reduce ? 'reduce' : 'no-preference' });
							}
						}
					},
					// Fails a test that sends a real request instead of a stubbed one.
					setupFiles: ['tests/ui-setup.ts'],
					include: ['src/**/*.svelte.test.ts'],
					exclude: ['src/lib/server/**']
				}
			},
			{
				extends: './vite.config.ts',
				test: {
					name: 'unit',
					environment: 'node',
					// Set before env.ts reads .env (which never overrides a set value), so a
					// test that loads the server's own database gets a fresh in-memory one,
					// never the developer's file.
					env: {
						DATABASE_PATH: ':memory:',
						SECRETS_KEY: Buffer.alloc(32, 1).toString('base64'),
						RELEASES_PATH: 'tests/no-releases'
					},
					include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
					exclude: ['src/**/*.svelte.test.ts']
				}
			}
		]
	}
}));

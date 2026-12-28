import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The root layout names the tab; the popped-out desktop is a window of its own. */
const TITLED = [
	'src/routes/(console)/machines/[id]/desktop/window/+page@.svelte',
	'src/routes/+layout.svelte'
];

describe('browser tab title (SPEC-PHONE-SESSIONS PS18)', () => {
	it('PS18: is BMuster everywhere but the popped-out desktop', () => {
		const titled = globSync('src/**/*.svelte')
			.filter((file) => readFileSync(file, 'utf8').includes('<title>'))
			.sort();
		expect(titled).toEqual(TITLED);
		expect(readFileSync('src/routes/+layout.svelte', 'utf8')).toContain('<title>BMuster</title>');
		expect(readFileSync('src/error.html', 'utf8')).toContain('<title>BMuster</title>');
	});
});

import { describe, expect, it } from 'vitest';
import { SETTING_DEFINITIONS, SETTING_KEYS } from '../settings/settings-definitions.ts';
import { SECURITY_SECTIONS } from './security-sections.ts';

describe('the parts of Settings → Security (SPEC-SECURITY-TAB ST1)', () => {
	it('ST1: every security setting is in exactly one part, and no other setting is', () => {
		const shown = SECURITY_SECTIONS.flatMap((section) => section.settings);
		const security = SETTING_KEYS.filter((key) => SETTING_DEFINITIONS[key].section === 'security');
		expect([...shown].sort()).toEqual([...security].sort());
	});
});

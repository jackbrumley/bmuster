import { describe, expect, it, vi } from 'vitest';
import { adminNav } from './console-nav.ts';

vi.mock('$app/paths', () => ({ resolve: (route: string) => route }));

describe('the admin menu (SPEC-SECURITY-TAB ST16)', () => {
	it('ST16: has no Sign-in item; Settings is where providers are set up', () => {
		expect(adminNav('admin').map((item) => item.label)).toEqual([
			'Users',
			'Groups',
			'Access rules',
			'Updates',
			'Settings'
		]);
	});
});

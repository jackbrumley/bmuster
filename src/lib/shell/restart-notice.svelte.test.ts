import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { Hosting } from '#lib/domain/settings/hosting.ts';
import RestartNotice from './restart-notice.svelte';

const HOSTING: Hosting = {
	arrival: { kind: 'proxy', address: '192.0.2.7' },
	commands: { restart: 'sudo systemctl restart bmuster-server', status: 's', log: 'l' },
	waiting: 'to-http'
};

describe('the waiting restart (SPEC-ADMIN-GUIDANCE AG2)', () => {
	it('AG2: says what changes, what to do on the proxy, and the restart command', async () => {
		const screen = await render(RestartNotice, { hosting: HOSTING });
		await expect.element(screen.getByText('Restart BMuster to apply a change')).toBeVisible();
		await expect.element(screen.getByText(/192\.0\.2\.7 to forward with http\./)).toBeVisible();
		await expect.element(screen.getByText('sudo systemctl restart bmuster-server')).toBeVisible();
	});

	it('AG2: shows nothing to members, or when nothing waits', async () => {
		const member = await render(RestartNotice, { hosting: null });
		expect(member.container.textContent.trim()).toBe('');
		await member.unmount();
		const applied = await render(RestartNotice, { hosting: { ...HOSTING, waiting: null } });
		expect(applied.container.textContent.trim()).toBe('');
	});
});

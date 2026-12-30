import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { BackupHealth } from '#lib/domain/settings/backup-health.ts';
import BackupNotice from './backup-notice.svelte';

const AT = '2026-11-20T03:00:00.000Z';
const FOLDER = '/var/lib/bmuster-server/backups';

describe('the nightly copy notice (SPEC-ADMIN-SAFETY part 4)', () => {
	it('AS8: a failed copy shows the reason and that there is no copy', async () => {
		const screen = await render(BackupNotice, {
			health: { kind: 'failed', reason: 'disk is full', atIso: AT, newestIso: null, folder: FOLDER }
		});
		await expect.element(screen.getByText(/disk is full/)).toBeVisible();
		await expect.element(screen.getByText(/There is no copy yet/)).toBeVisible();
	});

	it('AS8: copies that stopped say when BMuster must be on', async () => {
		const screen = await render(BackupNotice, {
			health: { kind: 'missing', newestIso: AT, folder: FOLDER, time: '03:00' }
		});
		await expect.element(screen.getByText(/every night at 03:00/)).toBeVisible();
	});

	it.each<BackupHealth | null>([null, { kind: 'off' }, { kind: 'fine', newestIso: AT }])(
		'AS8: nothing shows for %o',
		async (health) => {
			const screen = await render(BackupNotice, { health });
			expect(screen.container.textContent.trim()).toBe('');
		}
	);
});

import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { SecurityAlertView } from '#lib/domain/notifications/security-alerts.ts';
import SecurityAlertsNotice from './security-alerts-notice.svelte';

const refreshAll = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('$app/navigation', () => ({ refreshAll }));

const alerts = (count: number): SecurityAlertView[] =>
	Array.from({ length: count }, (_, index) => ({
		id: `alert-${index}`,
		summary: `Person ${index} was made an admin.`,
		madeBy: 'Ada from 192.0.2.7',
		atIso: new Date(Date.UTC(2026, 11, 28, 10, 30 - index)).toISOString()
	}));

describe('security alerts in the console (SPEC-SECURITY-HARDENING A9)', () => {
	it('SH9: shows the newest three, who made them, and how many more', async () => {
		const screen = await render(SecurityAlertsNotice, { alerts: alerts(5) });
		await expect.element(screen.getByText('Security changes were made')).toBeVisible();
		await expect.element(screen.getByText(/Person 0 was made an admin/)).toBeVisible();
		await expect.element(screen.getByText(/Person 2 was made an admin/)).toBeVisible();
		expect(screen.getByText(/Person 3 was made an admin/).query()).toBeNull();
		await expect.element(screen.getByText('And 2 more.')).toBeVisible();
		await expect.element(screen.getByText(/By Ada from 192\.0\.2\.7/).first()).toBeVisible();
		const link = screen.getByRole('link', { name: 'Open Activity' });
		expect(link.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(40);
	});

	it('SH9: Dismiss covers only up to the newest one shown', async () => {
		const fetched = vi.fn(() => Promise.resolve(Response.json({ dismissed: true })));
		vi.stubGlobal('fetch', fetched);
		const shown = alerts(2);
		const screen = await render(SecurityAlertsNotice, { alerts: shown });
		const button = screen.getByRole('button', { name: 'Dismiss' });
		expect(button.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(40);
		await button.click();
		await vi.waitFor(() => {
			expect(refreshAll).toHaveBeenCalled();
		});
		expect(fetched).toHaveBeenCalledWith(
			expect.stringContaining('/api/security-alerts/dismiss'),
			expect.objectContaining({
				method: 'POST',
				body: JSON.stringify({ upToIso: shown[0]?.atIso })
			})
		);
	});

	it('shows nothing when there are none', async () => {
		const screen = await render(SecurityAlertsNotice, { alerts: [] });
		expect(screen.container.textContent.trim()).toBe('');
	});
});

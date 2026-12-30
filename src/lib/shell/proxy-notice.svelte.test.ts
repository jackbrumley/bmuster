import '../../app.css';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { fakeAppPage } from '#tests/helpers/fake-app-page.svelte.ts';
import ProxyNotice from './proxy-notice.svelte';

const route = vi.hoisted(() => ({ id: '/(console)' }));
vi.mock('$app/state', () => ({
	page: {
		get url() {
			return fakeAppPage.url;
		},
		route
	}
}));

const UNKNOWN = { proxy: '172.18.0.2', client: '203.0.113.9' };
const TITLE = 'BMuster is behind a proxy it does not trust';

beforeEach(() => {
	localStorage.clear();
	route.id = '/(console)';
});

describe('PX5: the unknown proxy notice', () => {
	it('PX5: names the proxy and the address it would give, and links to the setting', async () => {
		const screen = await render(ProxyNotice, { unknown: UNKNOWN });
		await expect.element(screen.getByText(TITLE)).toBeVisible();
		await expect.element(screen.getByText('172.18.0.2')).toBeVisible();
		await expect.element(screen.getByText('203.0.113.9')).toBeVisible();
		await expect
			.element(screen.getByRole('link', { name: 'Review in Settings' }))
			.toHaveAttribute('href', '/settings/security#trusted-proxies');
	});

	it('PX5: shows nothing with nothing to say, or on the Security tab itself', async () => {
		const screen = await render(ProxyNotice, { unknown: null });
		expect(screen.container.textContent.trim()).toBe('');
		route.id = '/(console)/settings/security';
		const settings = await render(ProxyNotice, { unknown: UNKNOWN });
		expect(settings.container.textContent.trim()).toBe('');
	});

	it('PX5: stays dismissed for that proxy address only', async () => {
		const screen = await render(ProxyNotice, { unknown: UNKNOWN });
		await screen.getByRole('button', { name: 'Dismiss' }).click();
		await expect.element(screen.getByText(TITLE)).not.toBeInTheDocument();
		await screen.unmount();

		const again = await render(ProxyNotice, { unknown: { ...UNKNOWN, client: '203.0.113.10' } });
		await expect.element(again.getByText(TITLE)).not.toBeInTheDocument();
		await again.rerender({ unknown: { ...UNKNOWN, proxy: '172.18.0.3' } });
		await expect.element(again.getByText(TITLE)).toBeVisible();
	});
});

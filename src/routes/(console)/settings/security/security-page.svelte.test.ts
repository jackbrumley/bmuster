import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { ALWAYS_ON } from '#lib/domain/security/always-on.ts';
import { SECURITY_SECTIONS } from '#lib/domain/security/security-sections.ts';
import {
	SETTING_DEFINITIONS,
	SETTING_KEYS,
	type SettingView
} from '#lib/domain/settings/settings-definitions.ts';
import { TRUSTED_PROXIES_ANCHOR } from '#lib/domain/settings/trusted-proxies.ts';
import { LOCAL_TLS } from '#tests/helpers/long-data.ts';
import { SECURITY_PANELS } from '#tests/helpers/security-data.ts';
import { CONSOLE } from '../../phone-overflow-harness.ts';
import GeneralPage from '../+page.svelte';
import SecurityPage from './+page.svelte';

vi.mock('$app/navigation', () => ({ refreshAll: () => Promise.resolve() }));

const SETTINGS: SettingView[] = SETTING_KEYS.map((key) => ({
	key,
	value: SETTING_DEFINITIONS[key].defaultValue,
	isDefault: true,
	updated: { kind: 'never' }
}));

const PROVIDER = {
	id: '11111111-1111-4111-8111-111111111111',
	name: 'Authentik',
	kind: 'authentik' as const,
	issuer: 'https://auth.example.test/',
	clientId: 'bmuster',
	hasClientSecret: true,
	scopes: ['openid'],
	newPeople: 'invited' as const,
	enabled: true,
	createdIso: '2026-11-01T00:00:00Z'
};

function showSecurity() {
	return render(SecurityPage, {
		params: {},
		form: undefined,
		data: {
			...CONSOLE,
			settings: SETTINGS,
			facts: {
				twoFactorPolicy: 'off',
				adminsWithoutTwoFactor: [],
				providers: ['Authentik'],
				providerTwoFactor: true,
				email: { kind: 'ready' },
				emailDelivery: { kind: 'working' },
				alertsOff: [],
				addressBlocking: 'watch',
				riskyActions: 'watch'
			},
			providers: [PROVIDER],
			onlyWayIn: {},
			localTls: LOCAL_TLS,
			machines: [],
			...SECURITY_PANELS,
			proxies: { trusted: [], you: { address: '192.0.2.10', claim: { kind: 'none' } } }
		}
	});
}

const labelsIn = (section: 'security' | 'other'): string[] =>
	SETTING_KEYS.map((key) => SETTING_DEFINITIONS[key])
		.filter((definition) => (definition.section === 'security') === (section === 'security'))
		.map((definition) => definition.label);

const headings = (root: Element, tag: string): string[] =>
	[...root.querySelectorAll(tag)].map((heading) => heading.textContent.trim());

describe('Settings → Security (SPEC-SECURITY-TAB)', () => {
	it('ST1: has every security setting, in parts a link can go to', async () => {
		const { container } = await showSecurity();
		expect(headings(container, 'h3')).toEqual(expect.arrayContaining(labelsIn('security')));
		const parts = [...container.querySelectorAll('nav[aria-label="On this page"] a')];
		expect(parts.map((link) => link.getAttribute('href'))).toEqual(
			SECURITY_SECTIONS.map((section) => `/settings/security#${section.id}`)
		);
		for (const id of [...SECURITY_SECTIONS.map((section) => section.id), TRUSTED_PROXIES_ANCHOR]) {
			expect(container.querySelectorAll(`[id="${id}"]`), id).toHaveLength(1);
		}
		expect(headings(container, 'h2')).toEqual([
			'Status',
			'Sign-in',
			'Identity providers',
			'Password sign-in',
			'Network',
			'Trusted proxies',
			'Alerts and logs',
			'Log forwarding',
			'Address blocking',
			'Blocked now',
			'Refused in the last 7 days',
			'Always allowed or blocked',
			'Add an address',
			'Risky actions',
			'Rules',
			'Add a rule',
			'Noticed in the last 30 days',
			'Saved commands',
			'Always on'
		]);
	});

	it('ST1: General has none of them, and keeps Recovery', async () => {
		const { container } = await render(GeneralPage, {
			params: {},
			form: undefined,
			data: {
				...CONSOLE,
				settings: SETTINGS,
				recovery: {
					deployment: 'source',
					secrets: { kind: 'dotenv-or-environment' },
					snapshots: { kind: 'off', folder: '/data/backups' },
					commands: { resetPassword: 'reset-password', resetTwoFactor: 'reset-two-factor' }
				}
			}
		});
		const shown = headings(container, 'h3');
		expect(shown).toEqual(expect.arrayContaining(labelsIn('other')));
		expect(shown.filter((label) => labelsIn('security').includes(label))).toEqual([]);
		expect(headings(container, 'h2')).not.toContain('Trusted proxies');
		expect(container.querySelector('#recovery')?.textContent).toContain('Back up the secrets key');
	});

	it('ST2: Status names what needs attention, with where to change it', async () => {
		const screen = await showSecurity();
		// Two-factor, the proxy and the copies that CONSOLE says failed.
		await expect.element(screen.getByText('3 things need attention')).toBeVisible();
		await expect
			.element(screen.getByText('Two-factor sign-in is not required of admins'))
			.toBeVisible();
		await expect
			.element(screen.getByRole('link', { name: 'Open Trusted proxies' }))
			.toHaveAttribute('href', '/settings/security#trusted-proxies');
		await expect
			.element(screen.getByRole('link', { name: 'Open Recovery' }))
			.toHaveAttribute('href', '/settings#recovery');
	});

	it('Always on is a list with no switches', async () => {
		const { container } = await showSecurity();
		const part = container.querySelector('#always-on');
		if (part === null) throw new Error('No Always on');
		expect(headings(part, 'h3')).toEqual(ALWAYS_ON.map((protection) => protection.title));
		expect(part.querySelectorAll('button, input')).toHaveLength(0);
	});

	it('ST16: a provider is set up here, and its return address has not changed', async () => {
		const screen = await showSecurity();
		await screen.getByRole('button', { name: /Authentik/ }).click();
		await expect
			.element(screen.getByText(new RegExp(`/auth/oidc/${PROVIDER.id}/callback$`)))
			.toBeVisible();
	});

	it('a setting saves when it is changed', async () => {
		const fetched = vi.fn((_url: string, _init: RequestInit) =>
			Promise.resolve(Response.json({ settings: SETTINGS }))
		);
		vi.stubGlobal('fetch', fetched);
		const screen = await showSecurity();
		await screen
			.getByRole('group', { name: 'Block addresses that attack' })
			.getByRole('button', { name: 'Off', exact: true })
			.click();
		await expect.poll(() => fetched.mock.calls.length).toBe(1);
		expect(fetched.mock.calls[0]?.[1].body).toBe(
			JSON.stringify({ key: 'addressBlocking', value: 'off' })
		);
	});
});

import '../../app.css';
import { beforeEach, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { SettingKey } from '#lib/domain/settings/settings-definitions.ts';
import {
	LONG_DESCRIPTION,
	LONG_EMAIL,
	LONG_GROUP,
	LONG_HOSTNAME,
	LONG_MACHINE_NAME,
	LONG_PERSON,
	LONG_WORD,
	GROUP_NAMES,
	LOCAL_TLS,
	MACHINE_GROUP_ID,
	MACHINE,
	MACHINES,
	NOW
} from '#tests/helpers/long-data.ts';
import DiagnosticsPage from './settings/diagnostics/+page.svelte';
import EmailPage from './settings/email/+page.svelte';
import NotificationsPage from './settings/notifications/+page.svelte';
import SettingsPage from './settings/+page.svelte';
import SecurityPage from './settings/security/+page.svelte';
import { SECURITY_PANELS } from '#tests/helpers/security-data.ts';
import {
	CONSOLE,
	checkPhoneWidth,
	IN_CONSOLE,
	stubPhoneServer,
	type PhonePage
} from './phone-overflow-harness.ts';

/**
 * SPEC-PHONE-LAYOUT U1 for the settings pages; the setup is in phone-overflow-harness.ts.
 */

vi.mock('$app/navigation', () => ({ refreshAll: () => Promise.resolve(), goto: vi.fn() }));
vi.mock('$app/state', () => import('#tests/helpers/console-page-state.ts'));

const PAGES: PhonePage[] = [
	{
		name: 'Settings',
		ready: 'Settings',
		open: () =>
			render(
				SettingsPage,
				{
					params: {},
					form: undefined,
					data: {
						...CONSOLE,
						settings: [
							setting('organisationName', LONG_GROUP),
							setting('scamImpersonators', LONG_DESCRIPTION),
							setting('scamReportAdvice', LONG_DESCRIPTION),
							setting('defaultConsent', 'ask'),
							setting('agentUpdatePolicy', 'automatic'),
							setting('maxUploadGb', '10'),
							setting('serverUpdateChecks', true),
							setting('connectedNotice', true)
						],
						// SPEC-SERVER-INSTALL I17: long paths and commands at phone width.
						recovery: {
							deployment: 'windows',
							secrets: { kind: 'settings-file', path: `D:\\${LONG_GROUP}\\server.env` },
							snapshots: { kind: 'daily', folder: `D:\\${LONG_GROUP}\\backups`, keep: 14 },
							commands: {
								resetPassword: `& "C:\\Program Files\\BMuster Server\\current\\bmuster-server.exe" reset-password --data-dir 'D:\\${LONG_GROUP}' --email ada@example.com`,
								resetTwoFactor: `& "C:\\Program Files\\BMuster Server\\current\\bmuster-server.exe" reset-two-factor --data-dir 'D:\\${LONG_GROUP}' --email ada@example.com`
							}
						}
					}
				},
				IN_CONSOLE
			)
	},
	{
		name: 'Security settings',
		ready: LONG_GROUP,
		open: () =>
			render(
				SecurityPage,
				{
					params: {},
					form: undefined,
					data: {
						...CONSOLE,
						settings: [
							setting('twoFactorSignIn', 'admins'),
							setting('providerTwoFactor', true),
							setting('localNetworkMode', true),
							setting('alertAddressBlocked', false),
							setting('addressBlocking', 'watch'),
							setting('riskyActions', 'watch'),
							setting('pauseAfterHeldActions', '3'),
							setting('pauseAfterMachines', '10')
						],
						facts: {
							twoFactorPolicy: 'admins',
							adminsWithoutTwoFactor: [LONG_PERSON, LONG_WORD],
							providers: [LONG_GROUP],
							providerTwoFactor: false,
							email: { kind: 'ready' },
							emailDelivery: {
								kind: 'failed',
								atIso: '2026-11-01T00:00:00.000Z',
								error: `550 ${LONG_WORD}`
							},
							alertsOff: ['Alert: an address is blocked'],
							addressBlocking: 'watch',
							riskyActions: 'watch'
						},
						providers: [
							{
								id: '12121212-1212-4212-8212-121212121212',
								name: LONG_GROUP,
								kind: 'generic-oidc',
								issuer: `https://${LONG_HOSTNAME}/application/o/${LONG_WORD}/`,
								clientId: LONG_WORD,
								hasClientSecret: true,
								scopes: ['openid', 'email', 'profile', LONG_WORD],
								newPeople: 'auto-create',
								enabled: true,
								createdIso: '2026-11-01T00:00:00.000Z'
							}
						],
						onlyWayIn: { '12121212-1212-4212-8212-121212121212': [LONG_GROUP] },
						localTls: LOCAL_TLS,
						...SECURITY_PANELS,
						machines: [{ name: LONG_GROUP, host: LONG_HOSTNAME }],
						proxies: {
							trusted: ['2001:db8:ffff:ffff:ffff:ffff:ffff:fff0/124'],
							you: {
								address: '2001:db8:ffff:ffff:ffff:ffff:ffff:fffe',
								claim: {
									kind: 'claimed',
									address: '2001:db8:ffff:ffff:ffff:ffff:ffff:ffff',
									by: 'trusted-proxy'
								}
							}
						}
					}
				},
				IN_CONSOLE
			)
	},
	{
		name: 'Email settings',
		ready: LONG_EMAIL,
		open: () =>
			render(
				EmailPage,
				{
					params: {},
					form: undefined,
					data: {
						...CONSOLE,
						now: NOW,
						me: { email: LONG_EMAIL },
						settings: {
							enabled: true,
							fromName: LONG_GROUP,
							fromAddress: LONG_EMAIL,
							consoleUrl: `https://${LONG_HOSTNAME}`,
							smtpHost: LONG_HOSTNAME,
							smtpPort: 587,
							smtpSecurity: 'starttls',
							smtpUsername: LONG_EMAIL,
							password: { kind: 'set' }
						},
						readiness: { kind: 'ready' },
						delivery: {
							kind: 'failed',
							atIso: '2026-11-01T00:00:00.000Z',
							error: `550 ${LONG_WORD}`
						},
						machines: [{ name: LONG_GROUP, host: LONG_HOSTNAME }],
						recent: [
							{
								id: '13131313-1313-4313-8313-131313131313',
								kind: 'notification',
								to: LONG_EMAIL,
								subject: `${LONG_MACHINE_NAME} is offline`,
								createdIso: '2026-11-12T08:00:00.000Z',
								status: {
									kind: 'failed',
									atIso: '2026-11-12T08:01:00.000Z',
									attempts: 5,
									error: `550 5.1.1 ${LONG_EMAIL}: ${LONG_WORD}`
								}
							}
						]
					}
				},
				IN_CONSOLE
			)
	},
	{
		name: 'Notifications',
		ready: MACHINE.name,
		open: () =>
			render(
				NotificationsPage,
				{
					params: {},
					form: undefined,
					data: {
						...CONSOLE,
						rules: [
							{
								id: '14141414-1414-4414-8414-141414141414',
								eventKind: 'machine-offline',
								scope: { kind: 'machine', id: MACHINE.id, name: MACHINE.name },
								recipients: { kind: 'addresses', addresses: [LONG_EMAIL, LONG_EMAIL] },
								enabled: true,
								createdIso: '2026-11-01T00:00:00.000Z'
							}
						],
						emailReady: true,
						userGroups: GROUP_NAMES.user,
						machineGroups: [{ id: MACHINE_GROUP_ID, name: LONG_GROUP }],
						machines: MACHINES.map((each) => ({ id: each.id, name: each.name }))
					}
				},
				IN_CONSOLE
			)
	},
	{
		name: 'Diagnostics tokens',
		ready: LONG_WORD,
		open: () =>
			render(
				DiagnosticsPage,
				{
					params: {},
					form: undefined,
					data: {
						...CONSOLE,
						now: Date.parse('2026-11-12T09:00:00.000Z'),
						tokens: [
							{
								id: '15151515-1515-4515-8515-151515151515',
								name: LONG_WORD,
								ownerName: LONG_PERSON,
								createdIso: '2026-11-01T00:00:00.000Z',
								expiresIso: '2026-12-01T00:00:00.000Z',
								lastUsed: { kind: 'used', atIso: '2026-11-12T08:00:00.000Z' },
								state: 'active'
							}
						]
					}
				},
				IN_CONSOLE
			)
	}
];

function setting(key: SettingKey, value: string | boolean) {
	return { key, value, isDefault: false, updated: { kind: 'never' as const } };
}

beforeEach(stubPhoneServer);

checkPhoneWidth(PAGES);

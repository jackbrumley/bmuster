import type { SettingKey } from '../settings/settings-definitions.ts';

/**
 * The parts of Settings → Security, in the order the page shows them (SPEC-SECURITY-TAB 1), and
 * the settings in each. Links go to a part by its id. Browser-safe.
 */
export type SecuritySectionId =
	'status' | 'sign-in' | 'network' | 'alerts' | 'address-blocking' | 'risky-actions' | 'always-on';

export type SecuritySection = {
	id: SecuritySectionId;
	title: string;
	settings: readonly SettingKey[];
};

export const SECURITY_SECTIONS: readonly SecuritySection[] = [
	{ id: 'status', title: 'Status', settings: [] },
	{ id: 'sign-in', title: 'Sign-in', settings: ['twoFactorSignIn', 'providerTwoFactor'] },
	{ id: 'network', title: 'Network', settings: ['localNetworkMode'] },
	{
		id: 'alerts',
		title: 'Alerts and logs',
		settings: ['alertSignInPaused', 'alertAddressBlocked', 'alertNewDevice', 'alertAttackBurst']
	},
	{ id: 'address-blocking', title: 'Address blocking', settings: ['addressBlocking'] },
	{
		id: 'risky-actions',
		title: 'Risky actions',
		settings: ['riskyActions', 'pauseAfterHeldActions', 'pauseAfterMachines']
	},
	{ id: 'always-on', title: 'Always on', settings: [] }
];

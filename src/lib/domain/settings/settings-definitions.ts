import { z } from 'zod';
import { CONSENTS } from '../access/access.ts';
import { TWO_FACTOR_POLICIES } from '../auth/two-factor.ts';
import {
	PAUSE_HELD_ACTIONS,
	PAUSE_MACHINES,
	RISK_MODES,
	type RiskMode
} from '../risk/risk-settings.ts';
import { ADDRESS_BLOCKING_MODES, type AddressBlockingMode } from '../security/address-blocking.ts';

/**
 * Every server setting, declared once (SPEC-SIGN-IN S16): its key, type,
 * default, who may change it and how the Settings page shows it. Browser-safe,
 * so the page and the server read the same list. A new setting is one more
 * entry here; the compiler then lists every place that must handle it.
 */

type SettingControl =
	| { kind: 'switch' }
	| { kind: 'choice'; options: readonly { value: string; label: string }[] }
	/** On and off, with the confirmation and certificate details of SPEC-INSTALL-OPTIONS L2. */
	| { kind: 'local-network-mode' }
	/** Plain text in a box with Save: one line, or several (`multiline`). */
	| { kind: 'text'; lines: 'single' | 'multiline'; maxLength: number };

/** Where the Settings page lists a setting. */
export type SettingSection = 'general' | 'security' | 'phone-support';

export const SETTING_SECTIONS: readonly { id: SettingSection; title: string }[] = [
	{ id: 'general', title: 'General' },
	{ id: 'security', title: 'Security' },
	{ id: 'phone-support', title: 'Enrolment page' }
];

type SettingDefinition<T> = {
	label: string;
	description: string;
	schema: z.ZodType<T>;
	defaultValue: T;
	/** Who may change it. Only admins so far. */
	changedBy: 'admin';
	section: SettingSection;
	control: SettingControl;
};

const consentSchema = z.enum(CONSENTS);
const updatePolicySchema = z.enum(['automatic', 'manual']);
const twoFactorPolicySchema = z.enum(TWO_FACTOR_POLICIES);

/** Plain text up to `max` characters, trimmed; `required` refuses a blank one. */
function textSchema(max: number, required: boolean): z.ZodType<string> {
	const trimmed = z
		.string()
		.trim()
		.max(max, `Keep it to ${String(max)} characters.`);
	return required ? trimmed.min(1, 'This cannot be blank.') : trimmed;
}

const ORGANISATION_NAME_MAX = 80;
const SCAM_TEXT_MAX = 400;

/** Largest upload in the Files tab, in GB (SPEC-FILES F6). */
const UPLOAD_LIMITS_GB = ['1', '5', '10', '50', '100', '1000'] as const;
const uploadLimitSchema = z.enum(UPLOAD_LIMITS_GB);

/** The largest upload the setting allows, in bytes. */
export function maxUploadBytes(gigabytes: z.infer<typeof uploadLimitSchema>): number {
	return Number(gigabytes) * 1024 ** 3;
}

export const SETTING_DEFINITIONS = {
	serverUpdateChecks: {
		label: 'Check for server updates daily',
		description:
			'Ask GitHub once a day for a newer signed server release. Check for updates still works when this is off.',
		schema: z.boolean(),
		defaultValue: true,
		changedBy: 'admin',
		section: 'general',
		control: { kind: 'switch' }
	} satisfies SettingDefinition<boolean>,
	defaultConsent: {
		label: 'Default for new access rules',
		description:
			'Whether a new access rule connects straight away or asks the person at the screen first.',
		schema: consentSchema,
		defaultValue: 'unattended',
		changedBy: 'admin',
		section: 'general',
		control: {
			kind: 'choice',
			options: [
				{ value: 'unattended', label: 'Connect straight away' },
				{ value: 'ask', label: 'Ask the person at the screen' }
			]
		}
	} satisfies SettingDefinition<z.infer<typeof consentSchema>>,
	connectedNotice: {
		label: 'Show a notice while connected',
		description:
			'The person at the screen sees “<name> is connected (BMuster)” while a desktop or terminal session is open.',
		schema: z.boolean(),
		defaultValue: true,
		changedBy: 'admin',
		section: 'general',
		control: { kind: 'switch' }
	} satisfies SettingDefinition<boolean>,
	agentUpdatePolicy: {
		label: 'Agent updates',
		description:
			'Automatic: a new agent version goes to the Early updates group first, then to 10% of machines after an hour without a failure, then to all. A failure pauses it. Manual: machines update only when an admin chooses Update now on the Updates page.',
		schema: updatePolicySchema,
		defaultValue: 'automatic',
		changedBy: 'admin',
		section: 'general',
		control: {
			kind: 'choice',
			options: [
				{ value: 'automatic', label: 'Automatic, in stages' },
				{ value: 'manual', label: 'Manual' }
			]
		}
	} satisfies SettingDefinition<z.infer<typeof updatePolicySchema>>,
	maxUploadGb: {
		label: 'Largest upload in Files',
		description:
			'The biggest single file anyone can send to a machine from its Files tab. Uploads go in 8 MB pieces and resume after a dropped connection.',
		schema: uploadLimitSchema,
		defaultValue: '10',
		changedBy: 'admin',
		section: 'general',
		control: {
			kind: 'choice',
			options: UPLOAD_LIMITS_GB.map((value) => ({
				value,
				label: value === '1000' ? '1 TB' : `${value} GB`
			}))
		}
	} satisfies SettingDefinition<z.infer<typeof uploadLimitSchema>>,
	localNetworkMode: {
		label: 'Local network mode',
		description:
			'For a server used only inside your own network, with no domain: BMuster serves HTTPS itself with a certificate it makes, and agents trust only that certificate. Takes effect when BMuster restarts.',
		schema: z.boolean(),
		defaultValue: false,
		changedBy: 'admin',
		section: 'security',
		control: { kind: 'local-network-mode' }
	} satisfies SettingDefinition<boolean>,
	twoFactorSignIn: {
		label: 'Two-factor sign-in',
		description:
			'Who must type a code from an authenticator app after their password. Anyone can turn it on for themselves on their Account page.',
		schema: twoFactorPolicySchema,
		// Off for a server that updates, so nobody is locked out; setup makes a new server "admins".
		defaultValue: 'off',
		changedBy: 'admin',
		section: 'security',
		control: {
			kind: 'choice',
			options: [
				{ value: 'off', label: 'Off' },
				{ value: 'admins', label: 'Required for admins' },
				{ value: 'everyone', label: 'Required for everyone' }
			]
		}
	} satisfies SettingDefinition<z.infer<typeof twoFactorPolicySchema>>,
	providerTwoFactor: {
		label: 'Also ask after a sign-in provider',
		description:
			'On: people who sign in with Microsoft or another provider also type a BMuster code, if they have two-factor on or it is required for them. Someone who has not set it up does so at their next sign-in. Off: the provider alone decides.',
		schema: z.boolean(),
		// Off, so an update never adds a step nobody asked for.
		defaultValue: false,
		changedBy: 'admin',
		section: 'security',
		control: { kind: 'switch' }
	} satisfies SettingDefinition<boolean>,
	addressBlocking: {
		label: 'Block addresses that attack',
		description:
			'An address that tries scanner paths, floods the server or guesses passwords is blocked for 1 minute, and longer each time, up to 7 days. Watch only shows whom it would block and refuses nobody. People who are signed in go on working.',
		schema: z.enum(ADDRESS_BLOCKING_MODES),
		// Watched first, so an update never shuts anybody out.
		defaultValue: 'watch',
		changedBy: 'admin',
		section: 'security',
		control: {
			kind: 'choice',
			options: [
				{ value: 'off', label: 'Off' },
				{ value: 'watch', label: 'Watch only' },
				{ value: 'on', label: 'On' }
			]
		}
	} satisfies SettingDefinition<AddressBlockingMode>,
	alertSignInPaused: {
		label: 'Alert: an account is paused',
		description: 'Too many wrong passwords or codes for one account, or from one address.',
		schema: z.boolean(),
		defaultValue: true,
		changedBy: 'admin',
		section: 'security',
		control: { kind: 'switch' }
	} satisfies SettingDefinition<boolean>,
	alertAddressBlocked: {
		label: 'Alert: an address is blocked',
		description: 'Also in Watch only, for an address that would have been blocked.',
		schema: z.boolean(),
		defaultValue: true,
		changedBy: 'admin',
		section: 'security',
		control: { kind: 'switch' }
	} satisfies SettingDefinition<boolean>,
	alertNewDevice: {
		label: 'Alert: a sign-in from a new device',
		description:
			'Someone signs in with a browser they have not used here before. They are told too.',
		schema: z.boolean(),
		defaultValue: true,
		changedBy: 'admin',
		section: 'security',
		control: { kind: 'switch' }
	} satisfies SettingDefinition<boolean>,
	alertAttackBurst: {
		label: 'Alert: a burst of refused requests',
		description: 'The server refused 500 requests or more within 10 minutes.',
		schema: z.boolean(),
		defaultValue: true,
		changedBy: 'admin',
		section: 'security',
		control: { kind: 'switch' }
	} satisfies SettingDefinition<boolean>,
	riskyActions: {
		label: 'Risky actions',
		description:
			'Notices commands and file actions an intruder would try, such as reading passwords or turning off protection. Watch only records them. On also holds them until another admin approves, and pauses an account that sets off several. It catches careless and open attempts, not someone who hides what they do.',
		schema: z.enum(RISK_MODES),
		// Watched first, so an update never stops anybody's work.
		defaultValue: 'watch',
		changedBy: 'admin',
		section: 'security',
		control: {
			kind: 'choice',
			options: [
				{ value: 'off', label: 'Off' },
				{ value: 'watch', label: 'Watch only' },
				{ value: 'on', label: 'On' }
			]
		}
	} satisfies SettingDefinition<RiskMode>,
	pauseAfterHeldActions: {
		label: 'Pause an account after this many risky actions',
		description: 'Counted over 10 minutes, for rules that hold an action.',
		schema: z.enum(PAUSE_HELD_ACTIONS),
		defaultValue: '3',
		changedBy: 'admin',
		section: 'security',
		control: {
			kind: 'choice',
			options: PAUSE_HELD_ACTIONS.map((value) => ({ value, label: value }))
		}
	} satisfies SettingDefinition<(typeof PAUSE_HELD_ACTIONS)[number]>,
	pauseAfterMachines: {
		label: 'Pause an account that opens this many machines',
		description:
			'Different machines opened within 10 minutes, or 3 times the most the person usually opens, whichever is higher.',
		schema: z.enum(PAUSE_MACHINES),
		defaultValue: '10',
		changedBy: 'admin',
		section: 'security',
		control: { kind: 'choice', options: PAUSE_MACHINES.map((value) => ({ value, label: value })) }
	} satisfies SettingDefinition<(typeof PAUSE_MACHINES)[number]>,
	organisationName: {
		label: 'Organisation name',
		description:
			'Named on the enrolment page (/join) as the organisation that will manage the computer: “Add this computer to <organisation>”. Blank uses this server’s address.',
		schema: textSchema(ORGANISATION_NAME_MAX, false),
		defaultValue: '',
		changedBy: 'admin',
		section: 'phone-support',
		control: { kind: 'text', lines: 'single', maxLength: ORGANISATION_NAME_MAX }
	} satisfies SettingDefinition<string>,
	scamImpersonators: {
		label: 'Who scammers pretend to be',
		description:
			'In the warning on the enrolment page: “Scammers pretend to be from <this>, and ask you to install remote access.”',
		schema: textSchema(SCAM_TEXT_MAX, true),
		defaultValue: 'Microsoft, your bank, the police, the NBN or a computer company',
		changedBy: 'admin',
		section: 'phone-support',
		control: { kind: 'text', lines: 'single', maxLength: SCAM_TEXT_MAX }
	} satisfies SettingDefinition<string>,
	scamReportAdvice: {
		label: 'Where to report a scam',
		description:
			'Shown when the answers on the enrolment page look like a scam. Web addresses become links.',
		schema: textSchema(SCAM_TEXT_MAX, true),
		defaultValue:
			'Report it to Scamwatch: https://www.scamwatch.gov.au/report-a-scam, or call ReportCyber on 1300 292 371.',
		changedBy: 'admin',
		section: 'phone-support',
		control: { kind: 'text', lines: 'multiline', maxLength: SCAM_TEXT_MAX }
	} satisfies SettingDefinition<string>
} as const;

export type SettingKey = keyof typeof SETTING_DEFINITIONS;

export type SettingValues = {
	[K in SettingKey]: z.infer<(typeof SETTING_DEFINITIONS)[K]['schema']>;
};

export const SETTING_KEYS = Object.keys(SETTING_DEFINITIONS).filter(
	(key): key is SettingKey => key in SETTING_DEFINITIONS
);

/** One setting as the Settings page shows it. */
export type SettingView = {
	key: SettingKey;
	value: string | boolean;
	isDefault: boolean;
	updated: { kind: 'never' } | { kind: 'at'; iso: string };
};

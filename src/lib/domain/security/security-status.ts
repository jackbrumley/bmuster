import type { TwoFactorPolicy } from '../auth/two-factor.ts';
import type { RiskMode } from '../risk/risk-settings.ts';
import type { BackupHealth } from '../settings/backup-health.ts';
import type { EmailDelivery, EmailReadiness } from '../settings/email-settings-definitions.ts';
import { TRUSTED_PROXIES_ANCHOR, type UnknownProxy } from '../settings/trusted-proxies.ts';
import type { AddressBlockingMode } from './address-blocking.ts';
import type { SecuritySectionId } from './security-sections.ts';

/** What the database says, for Status (services/security/security-facts.ts gathers it). */
export type SecurityFacts = {
	twoFactorPolicy: TwoFactorPolicy;
	/** Admins who could set two-factor up and have not, by name. */
	adminsWithoutTwoFactor: readonly string[];
	/** The sign-in providers that are switched on, by name. */
	providers: readonly string[];
	providerTwoFactor: boolean;
	email: EmailReadiness;
	emailDelivery: EmailDelivery;
	/** The labels of the alerts that are switched off. */
	alertsOff: readonly string[];
	addressBlocking: AddressBlockingMode;
	riskyActions: RiskMode;
};

/** With what the console's notices already know about this request and the nightly copies. */
export type StatusFacts = SecurityFacts & {
	unknownProxy: UnknownProxy | null;
	/** Null in the dev server, which makes no copies. */
	backups: BackupHealth | null;
};

/** Where to put it right: a part of this page, or another page. */
export type StatusLink =
	| { to: 'here'; anchor: SecuritySectionId | typeof TRUSTED_PROXIES_ANCHOR; label: string }
	| { to: 'users' | 'email' | 'recovery'; label: string };

export type StatusItem = {
	id: string;
	state: 'good' | 'attention';
	title: string;
	detail: string;
	link: StatusLink;
};

const SIGN_IN: StatusLink = { to: 'here', anchor: 'sign-in', label: 'Open Sign-in' };
const EMAIL: StatusLink = { to: 'email', label: 'Open Email' };

function twoFactorPolicy({ twoFactorPolicy: policy }: StatusFacts): StatusItem {
	const id = 'two-factor-required';
	return policy === 'off'
		? {
				id,
				state: 'attention',
				title: 'Two-factor sign-in is not required of admins',
				detail: 'A stolen admin password is enough to reach every machine.',
				link: SIGN_IN
			}
		: {
				id,
				state: 'good',
				title: `Two-factor sign-in is required of ${policy === 'everyone' ? 'everyone' : 'admins'}`,
				detail: 'A password alone does not sign them in.',
				link: SIGN_IN
			};
}

function adminsWithoutTwoFactor(facts: StatusFacts): StatusItem {
	const id = 'admins-without-two-factor';
	const link: StatusLink = { to: 'users', label: 'Open Users' };
	const names = facts.adminsWithoutTwoFactor;
	if (names.length === 0) {
		return {
			id,
			state: 'good',
			title: 'Every admin has two-factor sign-in on',
			detail: 'Admins who sign in only with a provider use that provider’s own check.',
			link
		};
	}
	return {
		id,
		state: 'attention',
		title:
			names.length === 1
				? '1 admin has not set up two-factor sign-in'
				: `${String(names.length)} admins have not set up two-factor sign-in`,
		detail: `${names.join(', ')}. ${
			facts.twoFactorPolicy === 'off'
				? 'Each turns it on from the Account page.'
				: 'BMuster asks for it at the next sign-in.'
		}`,
		link
	};
}

function providerCode({ providers, providerTwoFactor }: StatusFacts): StatusItem {
	const id = 'provider-two-factor';
	if (providers.length === 0) {
		return {
			id,
			state: 'good',
			title: 'No sign-in provider is on',
			detail: 'Everyone signs in with a BMuster password.',
			link: SIGN_IN
		};
	}
	const names = providers.join(', ');
	return providerTwoFactor
		? {
				id,
				state: 'good',
				title: 'Provider sign-ins also ask for a BMuster code',
				detail: `After ${names}, people with two-factor on, or required, type a code.`,
				link: SIGN_IN
			}
		: {
				id,
				state: 'attention',
				title: 'Provider sign-ins never ask for a BMuster code',
				detail: `${names} alone decides who gets in. Turn on “Also ask after a sign-in provider”, unless the provider has two-factor of its own.`,
				link: SIGN_IN
			};
}

function email({ email: readiness, emailDelivery }: StatusFacts): StatusItem {
	const id = 'email';
	const only = 'Alerts show only in the console.';
	switch (readiness.kind) {
		case 'off':
			return { id, state: 'attention', title: 'Email is off', detail: only, link: EMAIL };
		case 'incomplete':
			return {
				id,
				state: 'attention',
				title: 'Email is not set up',
				detail: `${only} Missing: ${readiness.missing.join(', ')}.`,
				link: EMAIL
			};
		case 'ready':
			break;
	}
	switch (emailDelivery.kind) {
		case 'failed':
			return {
				id,
				state: 'attention',
				title: 'The last email was not sent',
				detail: `Until email works, alerts show only in the console. ${emailDelivery.error}`,
				link: EMAIL
			};
		case 'untested':
			return {
				id,
				state: 'good',
				title: 'Email is set up',
				detail: 'Nothing has been sent with these settings yet. A test email shows that they work.',
				link: EMAIL
			};
		case 'working':
			return {
				id,
				state: 'good',
				title: 'Email works',
				detail: 'Alerts also go to every admin by email.',
				link: EMAIL
			};
	}
}

function alerts({ alertsOff }: StatusFacts): StatusItem {
	const id = 'alerts';
	const link: StatusLink = { to: 'here', anchor: 'alerts', label: 'Open Alerts' };
	return alertsOff.length === 0
		? {
				id,
				state: 'good',
				title: 'Every alert is on',
				detail: 'Admins are told about attacks and new devices.',
				link
			}
		: {
				id,
				state: 'attention',
				title: alertsOff.length === 1 ? 'An alert is off' : 'Some alerts are off',
				detail: `Nobody is told about: ${alertsOff.join('; ')}.`,
				link
			};
}

function proxy({ unknownProxy }: StatusFacts): StatusItem {
	const id = 'proxy';
	const link: StatusLink = {
		to: 'here',
		anchor: TRUSTED_PROXIES_ANCHOR,
		label: 'Open Trusted proxies'
	};
	return unknownProxy === null
		? {
				id,
				state: 'good',
				title: 'BMuster sees your own address',
				detail: 'Your request did not come through a proxy that is not trusted.',
				link
			}
		: {
				id,
				state: 'attention',
				title: 'Requests come through a proxy that is not trusted',
				detail: `Everyone who comes through ${unknownProxy.proxy} is recorded with that address and shares one sign-in limit.`,
				link
			};
}

function backups(health: BackupHealth): StatusItem {
	const id = 'backups';
	const link: StatusLink = { to: 'recovery', label: 'Open Recovery' };
	switch (health.kind) {
		case 'off':
			return {
				id,
				state: 'attention',
				title: 'Nightly database copies are off',
				detail: 'BMUSTER_BACKUP_KEEP is 0, so BMuster makes no copy to go back to.',
				link
			};
		case 'failed':
			return {
				id,
				state: 'attention',
				title: 'The nightly database copy failed',
				detail: health.reason,
				link
			};
		case 'missing':
			return {
				id,
				state: 'attention',
				title: 'There is no recent database copy',
				detail: `BMuster copies the database every night at ${health.time}, so the server must be on then.`,
				link
			};
		case 'fine':
			return {
				id,
				state: 'good',
				title: 'The database is copied every night',
				detail:
					health.newestIso === null
						? 'This server is new, so its first copy is still to come.'
						: 'The newest copy is recent. Keep one away from this server too.',
				link
			};
	}
}

function addressBlocking({ addressBlocking: mode }: StatusFacts): StatusItem {
	const id = 'address-blocking';
	const link: StatusLink = {
		to: 'here',
		anchor: 'address-blocking',
		label: 'Open Address blocking'
	};
	switch (mode) {
		case 'off':
			return {
				id,
				state: 'attention',
				title: 'Address blocking is off',
				detail: 'An address that attacks can go on trying.',
				link
			};
		case 'watch':
			return {
				id,
				state: 'good',
				title: 'Address blocking is watching',
				detail: 'Watch only: it shows which addresses it would block, and refuses nobody.',
				link
			};
		case 'on':
			return {
				id,
				state: 'good',
				title: 'Address blocking is on',
				detail: 'An address that attacks is blocked, for longer each time.',
				link
			};
	}
}

function riskyActions({ riskyActions: mode }: StatusFacts): StatusItem {
	const id = 'risky-actions';
	const link: StatusLink = { to: 'here', anchor: 'risky-actions', label: 'Open Risky actions' };
	switch (mode) {
		case 'off':
			return {
				id,
				state: 'attention',
				title: 'Risky actions are not noticed',
				detail: 'Nothing marks a command or file action an intruder would try.',
				link
			};
		case 'watch':
			return {
				id,
				state: 'good',
				title: 'Risky actions are recorded',
				detail: 'Watch only: they are recorded, and nothing is held.',
				link
			};
		case 'on':
			return {
				id,
				state: 'good',
				title: 'Risky actions are held',
				detail: 'They wait until another admin approves.',
				link
			};
	}
}

/** Status on Settings → Security (SPEC-SECURITY-TAB ST2): what needs attention comes first. */
export function securityStatus(facts: StatusFacts): StatusItem[] {
	const items = [
		twoFactorPolicy(facts),
		adminsWithoutTwoFactor(facts),
		providerCode(facts),
		email(facts),
		alerts(facts),
		proxy(facts),
		...(facts.backups === null ? [] : [backups(facts.backups)]),
		addressBlocking(facts),
		riskyActions(facts)
	];
	return [
		...items.filter((item) => item.state === 'attention'),
		...items.filter((item) => item.state === 'good')
	];
}

export function statusSummary(items: readonly StatusItem[]): string {
	const waiting = items.filter((item) => item.state === 'attention').length;
	switch (waiting) {
		case 0:
			return 'Nothing needs attention';
		case 1:
			return '1 thing needs attention';
		default:
			return `${String(waiting)} things need attention`;
	}
}

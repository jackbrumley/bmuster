import { refusalLabel, type RefusalKind } from '../security/address-blocking.ts';
import type { ConsoleRole } from '../users/user.ts';

/** What a stranger did, or may have done (SPEC-SECURITY-TAB 5). Each kind has its own switch. */
export type AttackAlert =
	| { kind: 'sign-in-paused'; email: string; by: 'email' | 'address' }
	| {
			kind: 'address-blocked';
			address: string;
			reason: RefusalKind;
			minutes: number;
			/** Watch only: nothing was refused. */
			watched: boolean;
	  }
	| { kind: 'new-device'; person: string }
	| { kind: 'attack-burst'; refusals: number };

function minutesText(minutes: number): string {
	if (minutes < 60) {
		return minutes === 1 ? '1 minute' : `${String(minutes)} minutes`;
	}
	const hours = Math.round(minutes / 60);
	return hours === 1
		? '1 hour'
		: hours <= 24
			? `${String(hours)} hours`
			: `${String(hours / 24)} days`;
}

function attackText(alert: AttackAlert): string {
	switch (alert.kind) {
		case 'sign-in-paused':
			return alert.by === 'email'
				? `Sign-in for ${alert.email} is paused after too many wrong tries.`
				: `Sign-in from one address is paused after too many wrong tries. The last one was for ${alert.email}.`;
		case 'address-blocked':
			return `${alert.address} ${alert.watched ? 'would have been' : 'is'} blocked for ${minutesText(alert.minutes)}. Reason: ${refusalLabel(alert.reason).toLowerCase()}.`;
		case 'new-device':
			return `${alert.person} signed in with a new device.`;
		case 'attack-burst':
			return `The server refused ${String(alert.refusals)} requests within 10 minutes.`;
	}
}

/**
 * The security changes every admin is told about (SPEC-SECURITY-HARDENING A9). Browser-safe.
 * A new one is a case here and one `alertAdmins` call where the change is made.
 */
export type SecurityChange =
	| { kind: 'admin-added' | 'admin-disabled' | 'admin-enabled'; person: string }
	| { kind: 'role-changed'; person: string; role: ConsoleRole }
	| { kind: 'email-changed'; person: string; from: string; to: string }
	| { kind: 'two-factor-reset' | 'two-factor-turned-off' | 'password-reset'; person: string }
	| { kind: 'provider-added' | 'provider-changed' | 'provider-deleted'; provider: string }
	/** Settings by the name their page shows; never their values, which may be secret. */
	| { kind: 'settings-changed'; settings: readonly string[] }
	| { kind: 'risky-action'; person: string; rule: string; machines: string; held: boolean }
	| { kind: 'account-paused'; person: string; reason: string }
	/** The last admin who can act is never paused: their sessions end instead. */
	| { kind: 'account-signed-out'; person: string; reason: string }
	| { kind: 'account-resumed'; person: string }
	/** `unreported`: how many more there were since the last alert of this kind. */
	| { kind: 'attack'; alert: AttackAlert; unreported: number };

/** What happened, in one sentence. */
export function securityChangeText(change: SecurityChange): string {
	switch (change.kind) {
		case 'admin-added':
			return `${change.person} was added as an admin.`;
		case 'admin-disabled':
			return `The admin ${change.person} was disabled.`;
		case 'admin-enabled':
			return `The admin ${change.person} was enabled again.`;
		case 'role-changed':
			return change.role === 'admin'
				? `${change.person} was made an admin.`
				: `${change.person} is no longer an admin.`;
		case 'email-changed':
			return `The email address of ${change.person} changed from ${change.from} to ${change.to}.`;
		case 'two-factor-reset':
			return `Two-factor sign-in was reset for ${change.person}.`;
		case 'two-factor-turned-off':
			return `${change.person} turned off two-factor sign-in.`;
		case 'password-reset':
			return `The password of ${change.person} was reset.`;
		case 'provider-added':
			return `The sign-in provider ${change.provider} was added.`;
		case 'provider-changed':
			return `The sign-in provider ${change.provider} was changed.`;
		case 'provider-deleted':
			return `The sign-in provider ${change.provider} was deleted.`;
		case 'settings-changed':
			return `${change.settings.length === 1 ? 'A setting' : 'Settings'} changed: ${change.settings.join(', ')}.`;
		case 'risky-action':
			return `${change.person} set off the rule “${change.rule}” (${change.machines}). ${change.held ? 'It waits on the Approvals page for another admin.' : 'It was recorded, not stopped.'}`;
		case 'account-paused':
			return `The account of ${change.person} is paused. ${change.reason}`;
		case 'account-signed-out':
			return `${change.person} was signed out everywhere. ${change.reason} It is the only admin who can act, so it was not paused.`;
		case 'account-resumed':
			return `The account of ${change.person} can work again.`;
		case 'attack':
			return change.unreported === 0
				? attackText(change.alert)
				: `${attackText(change.alert)} Since the last alert like this there ${change.unreported === 1 ? 'was 1 more' : `were ${String(change.unreported)} more`}.`;
	}
}

/** One alert an admin has not dismissed yet. */
export type SecurityAlertView = { id: string; summary: string; madeBy: string; atIso: string };

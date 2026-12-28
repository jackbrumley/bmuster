import type { ConsoleRole } from '../users/user.ts';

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
	| { kind: 'settings-changed'; settings: readonly string[] };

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
	}
}

/** One alert an admin has not dismissed yet. */
export type SecurityAlertView = { id: string; summary: string; madeBy: string; atIso: string };

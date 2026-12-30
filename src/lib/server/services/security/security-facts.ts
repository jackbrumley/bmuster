import type { SecurityFacts } from '#lib/domain/security/security-status.ts';
import { SETTING_DEFINITIONS, type SettingKey } from '#lib/domain/settings/settings-definitions.ts';
import type { Queryable } from '../../database/connection.ts';
import { signInProviders } from '../auth/identity-providers.ts';
import { twoFactorOnSince } from '../auth/two-factor.ts';
import { emailDelivery } from '../email/email-delivery.ts';
import { emailReadiness } from '../settings/email-settings.ts';
import { getSetting } from '../settings/settings.ts';
import { listUsers } from '../users/users.ts';

const ALERTS = [
	'alertSignInPaused',
	'alertAddressBlocked',
	'alertNewDevice',
	'alertAttackBurst'
] as const satisfies readonly SettingKey[];

/**
 * What Status on Settings → Security goes by (SPEC-SECURITY-TAB ST2). The page adds what the
 * console's notices already know: the proxy this request came through, and the nightly copies.
 */
export function securityFacts(database: Queryable): SecurityFacts {
	const providerTwoFactor = getSetting(database, 'providerTwoFactor');
	const twoFactorOn = twoFactorOnSince(database);
	return {
		twoFactorPolicy: getSetting(database, 'twoFactorSignIn'),
		// Someone with no password can set it up only while it is also asked after a provider.
		adminsWithoutTwoFactor: listUsers(database)
			.filter(
				(user) =>
					user.role === 'admin' &&
					user.status.kind !== 'disabled' &&
					(user.hasPassword || providerTwoFactor) &&
					!twoFactorOn.has(user.id)
			)
			.map((user) => user.name),
		providers: signInProviders(database).map((provider) => provider.name),
		providerTwoFactor,
		email: emailReadiness(database),
		emailDelivery: emailDelivery(database),
		alertsOff: ALERTS.filter((key) => !getSetting(database, key)).map(
			(key) => SETTING_DEFINITIONS[key].label
		),
		addressBlocking: getSetting(database, 'addressBlocking'),
		riskyActions: getSetting(database, 'riskyActions')
	};
}

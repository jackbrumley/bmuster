import { eq } from 'drizzle-orm';
import { identityProviders, userIdentities, users } from '../../database/schema.ts';
import type { AppDatabase, Queryable } from '../../database/connection.ts';
import { recordAudit } from '../audit/audit.ts';
import { alertAdmins, type ChangedBy } from '../notifications/security-alerts.ts';
import { getSetting } from '../settings/settings.ts';
import { findUserById, userView, type UserChange, type UserRow } from '../users/users.ts';
import { endOtherAccess } from './end-access.ts';
import { usePasswordLinks } from './password-links.ts';
import { endSessionsForUser, signOutOtherSessions } from './sessions.ts';
import { endChallenges } from './sign-in-challenges.ts';
import { isTwoFactorOn, removeTwoFactor } from './two-factor.ts';

/**
 * Taking a password away, so that someone signs in through a provider only (SPEC-ADMIN-SAFETY
 * part 12): **security work**. A member's is an admin's to take; an admin's only their own, as
 * with setting one. It is refused unless a provider that is on will let them in, so nobody loses
 * their only way in. Everything made with the password ends, as when one is reset.
 */
export function useProviderOnly(
	database: AppDatabase,
	by: ChangedBy & {
		/** The console session making the change: it stays, when the change is to one's own. */
		token: string;
	},
	userId: string,
	now: number
): UserChange {
	return database.transaction((transaction): UserChange => {
		const user = findUserById(transaction, userId);
		if (user === undefined) {
			return { kind: 'refused', status: 404, message: 'No user with this id.' };
		}
		const own = user.id === by.userId;
		if (user.role === 'admin' && !own) {
			return {
				kind: 'refused',
				status: 409,
				message: 'Only a member can be changed here. Admins change how they sign in themselves.'
			};
		}
		if (user.passwordHash === null) {
			return { kind: 'done', user: userView(transaction, userId) };
		}
		const refusal = noWayIn(transaction, user);
		if (refusal !== undefined) {
			return { kind: 'refused', status: 409, message: refusal };
		}
		transaction.update(users).set({ passwordHash: null }).where(eq(users.id, userId)).run();
		usePasswordLinks(transaction, userId, now);
		// Kept while the server also asks after a provider: they will need it at the next sign-in.
		const dropsTwoFactor =
			isTwoFactorOn(transaction, userId) && !getSetting(transaction, 'providerTwoFactor');
		if (!getSetting(transaction, 'providerTwoFactor')) {
			removeTwoFactor(transaction, userId);
		}
		endChallenges(transaction, userId);
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: by.userId },
				kind: 'user-details-changed',
				target: user.email,
				machineId: null,
				detail: {
					'sign-in': 'password removed, provider only',
					...(dropsTwoFactor ? { 'two-factor': 'removed with the password' } : {})
				}
			},
			now
		);
		if (dropsTwoFactor) {
			alertAdmins(
				transaction,
				{ kind: 'two-factor-reset', person: user.name },
				{ kind: 'user', userId: by.userId, ip: by.ip },
				now
			);
		}
		if (own) {
			signOutOtherSessions(transaction, by.token, user, now);
		} else {
			endSessionsForUser(transaction, userId);
		}
		endOtherAccess(transaction, userId, now);
		return { kind: 'done', user: userView(transaction, userId) };
	});
}

/** Why no provider would let them in, or undefined when one will. */
function noWayIn(database: Queryable, user: UserRow): string | undefined {
	const linked = database
		.select({ enabled: identityProviders.enabled })
		.from(userIdentities)
		.innerJoin(identityProviders, eq(identityProviders.id, userIdentities.providerId))
		.where(eq(userIdentities.userId, user.id))
		.all();
	if (linked.some((provider) => provider.enabled)) {
		return undefined;
	}
	if (linked.length > 0) {
		return `The sign-in provider ${user.name} uses is turned off, so they could not sign in.`;
	}
	// An account in use is never linked by its email (SPEC-SIGN-IN S10): its owner links it.
	if (user.lastSignInAt !== null) {
		return `${user.name} has not linked a sign-in provider. They link it from their Account page first.`;
	}
	const on = database
		.select({ id: identityProviders.id })
		.from(identityProviders)
		.where(eq(identityProviders.enabled, true))
		.get();
	return on === undefined
		? 'No sign-in provider is turned on, so they could not sign in.'
		: undefined;
}

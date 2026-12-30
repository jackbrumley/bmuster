import type { Invitation, SignInChoice } from '#lib/domain/users/invitation.ts';
import type { ConsoleRole, ConsoleUser, UserView } from '#lib/domain/users/user.ts';
import type { AppDatabase, Queryable } from '../../database/connection.ts';
import { areUserGroups, setGroupsOfMember } from '../access/groups.ts';
import { recordAudit } from '../audit/audit.ts';
import { signInProviders } from '../auth/identity-providers.ts';
import {
	createPasswordLink,
	findUsableLink,
	INVITATION_LINK_DAYS,
	linkPath,
	usePasswordLinks
} from '../auth/password-links.ts';
import { hashPassword } from '../auth/passwords.ts';
import { sessionOrChallenge, type SignInNext } from '../auth/sign-in-steps.ts';
import type { SignInClient } from '../auth/client.ts';
import { emailDelivery } from '../email/email-delivery.ts';
import { enqueueEmail } from '../email/email-queue.ts';
import { invitationEmail, providerInvitationEmail } from '../email/templates.ts';
import { emailSetup } from '../settings/email-settings.ts';
import { addUser, findUserById, markSignedIn, setPasswordHash, type UserChange } from './users.ts';

/**
 * Invitations (SPEC-EMAIL E5). An admin adds someone and chooses how they
 * sign in. "Invite" makes a single-use link (7 days) where they choose their
 * own password: emailed when email is set up, otherwise handed to the admin
 * to pass on, and both while email has not worked yet (SPEC-ADMIN-SAFETY part 5). Someone who signs in only through a provider is emailed how to
 * sign in, with no link to set a password.
 */
export type InviteContext = {
	secretsKey: Buffer;
	/** Where the admin is using the console; links fall back to it while email is off. */
	adminOrigin: string;
	/** The admin's address, for the alert when they add an admin. */
	ip: string;
};

type Refused = Extract<UserChange, { kind: 'refused' }>;

export type InvitedUser = { kind: 'done'; user: UserView; invitation: Invitation } | Refused;

/**
 * Adds someone, puts them in their groups (SPEC-ADMIN-SAFETY part 10) and tells them how to sign
 * in, all together or not at all.
 */
export async function addUserAndInvite(
	database: AppDatabase,
	actor: ConsoleUser,
	input: {
		name: string;
		email: string;
		role: ConsoleRole;
		signIn: SignInChoice;
		userGroupIds: readonly string[];
	},
	context: InviteContext,
	now: number
): Promise<InvitedUser> {
	const passwordHash =
		input.signIn.kind === 'password' ? await hashPassword(input.signIn.value) : null;
	return database.transaction((transaction) => {
		if (!areUserGroups(transaction, input.userGroupIds)) {
			return {
				kind: 'refused',
				status: 404,
				message: 'A chosen group was deleted, so nobody was added. Reload the page and try again.'
			};
		}
		const added = addUser(
			transaction,
			{ userId: actor.id, ip: context.ip },
			{ name: input.name, email: input.email, role: input.role, passwordHash },
			now
		);
		if (added.kind === 'refused') {
			return added;
		}
		const { user } = added;
		const grouped = setGroupsOfMember(
			transaction,
			'user',
			actor.id,
			user.id,
			input.userGroupIds,
			now
		);
		if (grouped.kind === 'refused') {
			throw new Error(`New user ${user.id} could not join their groups: ${grouped.message}`);
		}
		switch (input.signIn.kind) {
			case 'password':
				return { kind: 'done', user, invitation: { kind: 'none' } };
			case 'provider':
				return {
					kind: 'done',
					user,
					invitation: tellProviderSignIn(transaction, actor, user, context.secretsKey, now)
				};
			case 'invite': {
				const sent = inviteUser(transaction, actor, user.id, context, now);
				if (sent.kind === 'refused') {
					throw new Error(`New user ${user.id} could not be invited: ${sent.message}`);
				}
				return { kind: 'done', user, invitation: sent.invitation };
			}
		}
	});
}

function tellProviderSignIn(
	database: Queryable,
	actor: ConsoleUser,
	user: UserView,
	secretsKey: Buffer,
	now: number
): Invitation {
	const setup = emailSetup(database, secretsKey, 'queue');
	if (setup.kind === 'not-ready') {
		return { kind: 'none' };
	}
	const providers = signInProviders(database).map((provider) => provider.name);
	enqueueEmail(
		database,
		{
			kind: 'invitation',
			to: user.email,
			email: providerInvitationEmail(user.name, actor.name, providers, `${setup.consoleUrl}/login`)
		},
		{ kind: 'plain' },
		now
	);
	return { kind: 'emailed', to: user.email };
}

/** How the audit entry says the invitation went out. */
const DELIVERY_TEXT: Record<Exclude<Invitation['kind'], 'none'>, string> = {
	emailed: 'email',
	'emailed-and-link': 'email, and a link for the admin',
	link: 'link for the admin'
};

/**
 * Makes a new invitation link for someone with no password yet (earlier
 * links stop working), and emails it or returns it for the admin.
 */
export function inviteUser(
	database: Queryable,
	actor: ConsoleUser,
	userId: string,
	context: Omit<InviteContext, 'ip'>,
	now: number
): { kind: 'done'; invitation: Invitation } | Refused {
	const setup = emailSetup(database, context.secretsKey, 'queue');
	return database.transaction((transaction) => {
		const user = findUserById(transaction, userId);
		if (user === undefined) {
			return { kind: 'refused', status: 404, message: 'No user with this id.' };
		}
		if (user.passwordHash !== null) {
			return {
				kind: 'refused',
				status: 409,
				message: 'They already have a password. Reset it from Edit instead.'
			};
		}
		if (user.disabledAt !== null) {
			return { kind: 'refused', status: 409, message: 'Enable them before inviting them.' };
		}
		// Whoever holds the link sets the password, and that would be the account of another admin.
		if (user.role === 'admin' && user.lastSignInAt !== null) {
			return {
				kind: 'refused',
				status: 409,
				message: 'An admin who has signed in sets their own password, from Users.'
			};
		}
		const link = createPasswordLink(transaction, user.id, 'invitation', now);
		const path = linkPath('invitation', link.token);
		let invitation: Exclude<Invitation, { kind: 'none' }>;
		if (setup.kind === 'ready') {
			enqueueEmail(
				transaction,
				{
					kind: 'invitation',
					to: user.email,
					email: invitationEmail(
						user.name,
						actor.name,
						`${setup.consoleUrl}${path}`,
						INVITATION_LINK_DAYS
					)
				},
				{ kind: 'sealed', secretsKey: context.secretsKey },
				now
			);
			invitation =
				emailDelivery(transaction).kind === 'working'
					? { kind: 'emailed', to: user.email }
					: {
							kind: 'emailed-and-link',
							to: user.email,
							url: `${setup.consoleUrl}${path}`,
							expiresIso: link.expiresAt.toISOString()
						};
		} else {
			invitation = {
				kind: 'link',
				url: `${context.adminOrigin}${path}`,
				expiresIso: link.expiresAt.toISOString()
			};
		}
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: actor.id },
				kind: 'invitation-created',
				target: user.email,
				machineId: null,
				detail: { delivery: DELIVERY_TEXT[invitation.kind] }
			},
			now
		);
		return { kind: 'done', invitation };
	});
}

/** What the invitation page shows before the person chooses a password. */
export type InvitationLookup =
	{ kind: 'usable'; name: string; email: string } | { kind: 'unusable' };

export function lookUpInvitation(
	database: AppDatabase,
	token: string,
	now: number
): InvitationLookup {
	const link = findUsableLink(database, token, 'invitation', now);
	return link.kind === 'usable'
		? { kind: 'usable', name: link.user.name, email: link.user.email }
		: link;
}

export type AcceptOutcome = { kind: 'accepted'; next: SignInNext } | { kind: 'unusable' };

/**
 * Sets their password, uses up the link and signs them in, or takes them to two-factor set-up
 * first when the server requires it for them (SPEC-TWO-FACTOR 2.2).
 */
export async function acceptInvitation(
	database: AppDatabase,
	token: string,
	password: string,
	client: SignInClient,
	now: number
): Promise<AcceptOutcome> {
	if (findUsableLink(database, token, 'invitation', now).kind === 'unusable') {
		return { kind: 'unusable' };
	}
	const passwordHash = await hashPassword(password);
	return database.transaction((transaction) => {
		const link = findUsableLink(transaction, token, 'invitation', now);
		if (link.kind === 'unusable' || link.user.passwordHash !== null) {
			return { kind: 'unusable' };
		}
		setPasswordHash(transaction, link.user.id, passwordHash);
		usePasswordLinks(transaction, link.user.id, now);
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: link.user.id },
				kind: 'invitation-accepted',
				target: link.user.email,
				machineId: null,
				detail: {}
			},
			now
		);
		const next = sessionOrChallenge(transaction, link.user, client, now);
		if (next.kind === 'session') {
			markSignedIn(transaction, link.user.id, now);
		}
		return { kind: 'accepted', next };
	});
}

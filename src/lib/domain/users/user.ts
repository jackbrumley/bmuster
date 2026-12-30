/** People who sign in to the console. Browser-safe. */

/** Console-wide role. Admins manage users, groups, rules, settings and enrolment. */
export type ConsoleRole = 'admin' | 'member';

export const CONSOLE_ROLES: readonly ConsoleRole[] = ['admin', 'member'];

export function roleLabel(role: ConsoleRole): string {
	switch (role) {
		case 'admin':
			return 'Admin';
		case 'member':
			return 'Member';
	}
}

/** The signed-in person, as the console frame and the guards see them. */
export type ConsoleUser = {
	id: string;
	name: string;
	email: string;
	role: ConsoleRole;
};

/** One row of the Users page. */
export type UserView = {
	id: string;
	name: string;
	email: string;
	role: ConsoleRole;
	status:
		| { kind: 'active' }
		| { kind: 'disabled'; disabledIso: string }
		/** Stopped until another admin has looked (SPEC-RISKY-ACTIONS part 2). */
		| { kind: 'paused'; pausedIso: string; reason: string };
	hasPassword: boolean;
	/**
	 * Names of the providers this person has signed in with. While there are
	 * any, the email belongs to the provider and is not edited here.
	 */
	providerNames: string[];
	lastSignIn: { kind: 'never' } | { kind: 'at'; iso: string };
	createdIso: string;
};

/** "Password, Microsoft": how someone signs in, as the Users page and its export show it. */
export function signInSummary(user: Pick<UserView, 'hasPassword' | 'providerNames'>): string {
	const methods = [...(user.hasPassword ? ['Password'] : []), ...user.providerNames];
	return methods.length === 0 ? 'Not signed in yet' : methods.join(', ');
}

/** Never signed in, no password and no provider: an invitation can be (re)sent. */
export function canInvite(user: UserView): boolean {
	return (
		user.status.kind === 'active' &&
		!user.hasPassword &&
		user.providerNames.length === 0 &&
		user.lastSignIn.kind === 'never'
	);
}

/** Whether someone can use BMuster now, in one word, for the users export. */
export function userStatusLabel(status: UserView['status']): string {
	switch (status.kind) {
		case 'active':
			return 'Active';
		case 'disabled':
			return 'Disabled';
		case 'paused':
			return 'Paused';
	}
}

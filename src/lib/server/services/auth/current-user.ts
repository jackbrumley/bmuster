import type { ConsoleUser } from '#lib/domain/users/user.ts';
import type { Queryable } from '../../database/connection.ts';
import { findUserById, toConsoleUser, mayAct } from '../users/users.ts';
import { endSession, findSession } from './sessions.ts';

/**
 * The person behind a session cookie. A disabled person's session is ended here too, in case one
 * outlived the disable; a paused person stays signed in, but only to be told so.
 */
export function sessionPerson(
	database: Queryable,
	token: string,
	used: boolean,
	now: number
): { kind: 'none' } | { kind: 'active' | 'paused'; user: ConsoleUser } {
	const session = findSession(database, token, used, now);
	switch (session.kind) {
		case 'none':
			return { kind: 'none' };
		case 'active': {
			const user = findUserById(database, session.userId);
			if (user?.disabledAt !== null) {
				endSession(database, token);
				return { kind: 'none' };
			}
			return { kind: mayAct(user) ? 'active' : 'paused', user: toConsoleUser(user) };
		}
	}
}

/** The person behind a session cookie who may act, or undefined: for live feeds. */
export function authenticateSession(
	database: Queryable,
	token: string,
	now: number
): ConsoleUser | undefined {
	const person = sessionPerson(database, token, false, now);
	return person.kind === 'active' ? person.user : undefined;
}

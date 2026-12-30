import type { RequestEvent } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { database } from '../database/app-database.ts';
import { isAgentPath } from '../guards/agent-paths.ts';
import { isBearerPath } from '../guards/bearer-paths.ts';
import { sessionPerson } from '../services/auth/current-user.ts';
import { SESSION_COOKIE } from '../services/auth/sessions.ts';
import { addressWatch } from '../services/limits/refusals.ts';
import { clientTrace } from './client-address.ts';

const PAUSED_PAGE = '/account-paused';

const wantsPage = (event: RequestEvent): boolean =>
	event.request.headers.get('accept')?.includes('text/html') === true;

/** Opening a page and changing something is somebody at work; an open page asks for data by itself. */
const isUse = (event: RequestEvent): boolean =>
	event.request.method !== 'GET' || (wantsPage(event) && !event.isDataRequest);

/** The address guard has to know a proxy nobody trusts yet, or it could block everybody at once. */
function noteSharedProxy(event: RequestEvent): void {
	const { address, claim } = clientTrace(event);
	if (claim.kind === 'claimed' && claim.by === 'connection') {
		addressWatch()?.signedInThrough(address);
	}
}

/** What a paused person gets for everything but the page that says so and signing out. */
function pausedReply(event: RequestEvent): Response {
	return wantsPage(event)
		? new Response(null, { status: 303, headers: { location: PAUSED_PAGE } })
		: Response.json(
				{ message: 'Your account is paused. Another admin can let it work again.' },
				{ status: 403 }
			);
}

/**
 * Reads the session cookie into `locals.session`; drops a cookie whose session has ended. A paused
 * account (SPEC-RISKY-ACTIONS part 2) is turned away here, before any page or endpoint, so none can
 * forget to ask.
 */
export const session: Handle = ({ event, resolve }) => {
	event.locals.session = { kind: 'none' };
	// Agents and AI assistants carry their own credentials; the console cookie is ignored (SPEC-MCP M4).
	if (isAgentPath(event.url.pathname) || isBearerPath(event.url.pathname)) {
		return resolve(event);
	}
	const token = event.cookies.get(SESSION_COOKIE);
	if (token === undefined) {
		return resolve(event);
	}
	const person = sessionPerson(database, token, isUse(event), Date.now());
	switch (person.kind) {
		case 'none':
			event.cookies.delete(SESSION_COOKIE, { path: '/' });
			break;
		case 'active':
			event.locals.session = { kind: 'signed-in', user: person.user };
			noteSharedProxy(event);
			break;
		case 'paused':
			// By the route, not the address as typed: an address can be written in more than one way.
			if (event.route.id === '/logout') {
				event.locals.session = { kind: 'signed-in', user: person.user };
			} else if (event.route.id !== PAUSED_PAGE) {
				return pausedReply(event);
			}
	}
	return resolve(event);
};

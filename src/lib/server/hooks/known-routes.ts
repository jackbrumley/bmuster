import type { Handle } from '@sveltejs/kit/hooks';
import { SESSION_COOKIE } from '../services/auth/sessions.ts';
import { noteRefused } from './note-refusal.ts';

/**
 * An address BMuster has no page or endpoint for (SPEC-ADMIN-SAFETY part 14): **security work**.
 * The router knows every address, so whatever a scanner tries ends here, before a session or the
 * database is asked. Someone with a session cookie gets the console's own "not found" page.
 */
export const knownRoutes: Handle = ({ event, resolve }) => {
	if (event.route.id !== null || event.cookies.get(SESSION_COOKIE) !== undefined) {
		return resolve(event);
	}
	noteRefused(event, 'unknown-address');
	return new Response('There is nothing at this address.', {
		status: 404,
		headers: { 'content-type': 'text/plain; charset=utf-8' }
	});
};

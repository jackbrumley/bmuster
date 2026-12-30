import type { Handle } from '@sveltejs/kit/hooks';
import { database } from '../database/app-database.ts';
import { isAgentPath } from '../guards/agent-paths.ts';
import { addressGuard } from '../services/security/address-guard.ts';
import { noteRefused } from './note-refusal.ts';

/**
 * Refuses a blocked address once it is known who is signed in (SPEC-SECURITY-TAB 3): **security
 * work**. The first look at a request (request-gate.ts) refuses most of them already; it lets one
 * with a session cookie pass, and here a made-up cookie turns out to be nobody's. An agent proves
 * itself with its signature, whatever address it shares.
 */
export const blockedAddress: Handle = ({ event, resolve }) => {
	const verdict = addressGuard(database).verdict(event.getClientAddress(), Date.now());
	if (
		verdict === 'none' ||
		isAgentPath(event.url.pathname) ||
		(verdict === 'blocked' && event.locals.session.kind === 'signed-in')
	) {
		return resolve(event);
	}
	noteRefused(event, 'blocked');
	return new Response('Forbidden', {
		status: 403,
		headers: { 'content-type': 'text/plain; charset=utf-8' }
	});
};

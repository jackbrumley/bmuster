import type { Handle } from '@sveltejs/kit/hooks';
import { requestLimiter, type RequestLimiter } from '../services/limits/request-limits.ts';
import { noteRefused } from './note-refusal.ts';
import { refuseRequest } from './refuse-request.ts';

/**
 * How often one address may use what answers strangers (SPEC-ADMIN-SAFETY part 14): **security
 * work**. On top of the limits on wrong passwords, codes and links, which count failures. The
 * numbers leave room for an office behind one address. Signed agent requests are not limited here:
 * a whole fleet can share an address, and each request proves which machine it is.
 */
const MINUTE = 60_000;

const signIn = requestLimiter({ max: 60, windowMs: MINUTE });
const emailedLinks = requestLimiter({ max: 60, windowMs: MINUTE });
const forgot = requestLimiter({ max: 10, windowMs: 15 * MINUTE });
const setup = requestLimiter({ max: 10, windowMs: 10 * MINUTE });
const provider = requestLimiter({ max: 60, windowMs: MINUTE });
const assistants = requestLimiter({ max: 300, windowMs: MINUTE });
const assistantCalls = requestLimiter({ max: 1200, windowMs: MINUTE });
const enrolments = requestLimiter({ max: 300, windowMs: MINUTE });

/** The limit on a request, by its route (an address can be written in more than one way). */
export function limiterFor(method: string, routeId: string | null): RequestLimiter | undefined {
	if (routeId === null) {
		return undefined;
	}
	const reads = method === 'GET' || method === 'HEAD';
	if (routeId === '/login/forgot') {
		return reads ? undefined : forgot;
	}
	if (routeId === '/setup') {
		return reads ? undefined : setup;
	}
	if (routeId.startsWith('/login/reset/') || routeId.startsWith('/invite/')) {
		return emailedLinks;
	}
	if (routeId === '/login' || routeId.startsWith('/login/')) {
		return reads ? undefined : signIn;
	}
	if (routeId.startsWith('/auth/')) {
		return provider;
	}
	if (routeId === '/mcp') {
		return assistantCalls;
	}
	if (routeId.startsWith('/oauth/') || routeId.startsWith('/.well-known/')) {
		return assistants;
	}
	return routeId === '/agent/v1/enrol' ? enrolments : undefined;
}

export const rateLimit: Handle = ({ event, resolve }) => {
	const limiter = limiterFor(event.request.method, event.route.id);
	if (limiter === undefined || limiter.take(event.getClientAddress(), Date.now())) {
		return resolve(event);
	}
	noteRefused(event, 'too-many');
	return refuseRequest(
		event,
		429,
		'Too many requests from this address. Wait a few minutes, then try again.'
	);
};

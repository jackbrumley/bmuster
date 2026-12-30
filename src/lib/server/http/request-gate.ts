import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import type { RefusalKind } from '../../domain/security/address-blocking.ts';
import { addressWatch, isFromAnotherSite, type RawVisit } from '../services/limits/refusals.ts';

/**
 * The first look at every request, before the app and its files (SPEC-ADMIN-SAFETY part 14):
 * **security work**. It turns away what no person, agent or assistant of BMuster sends, for almost
 * no work: addresses and methods BMuster does not use, and the well-known paths scanners try on
 * every site. It is a filter, not the lock on the door: everything behind it checks for itself.
 */

/** Room for a provider's sign-in reply, whose code can be a few thousand characters. */
const MAX_URL = 8192;
/** Longer than any address BMuster has; the test works the longest one out from the routes. */
const MAX_PATH = 512;

const METHODS: ReadonlySet<string> = new Set([
	'GET',
	'HEAD',
	'POST',
	'PUT',
	'PATCH',
	'DELETE',
	'OPTIONS'
]);

/** Programs and leftovers of other software. BMuster serves none of these. */
const PROBES = [
	/\.(?:php\d?|phtml|aspx?|ashx|jspx?|cgi|do|action|sql|bak|old|swp|ini|log|ya?ml)$/i,
	/^\/(?:wp-|wordpress|xmlrpc|phpmyadmin|pma|cgi-bin|vendor\/|actuator|solr|owa\/|autodiscover|boaform|HNAP1)/i
];

export type GateAnswer = { kind: 'pass' } | { kind: 'refuse'; status: 400 | 404 | 405 | 414 };

const refuse = (status: 400 | 404 | 405 | 414): GateAnswer => ({ kind: 'refuse', status });

export function lookAt(method: string | undefined, url: string | undefined): GateAnswer {
	if (method === undefined || url === undefined) {
		return refuse(400);
	}
	if (!METHODS.has(method)) {
		return refuse(405);
	}
	const [path = ''] = url.split('?', 1);
	if (url.length > MAX_URL || path.length > MAX_PATH) {
		return refuse(414);
	}
	let plain: string;
	try {
		plain = decodeURIComponent(path);
	} catch {
		return refuse(400);
	}
	// Anything but a plain path: a control character, a backslash, or another server's address.
	if (!plain.startsWith('/') || /[\p{Cc}\\]/u.test(plain)) {
		return refuse(400);
	}
	const parts = plain.split('/');
	if (parts.includes('..')) {
		return refuse(400);
	}
	// .env, .git/config, .aws/credentials and the like.
	if (parts.some((part) => part.startsWith('.') && part !== '.well-known')) {
		return refuse(404);
	}
	return PROBES.some((probe) => probe.test(plain)) ? refuse(404) : { kind: 'pass' };
}

const WORDS = {
	400: 'Bad request',
	403: 'Forbidden',
	404: 'Not found',
	405: 'Method not allowed',
	414: 'Address too long'
} as const;

function kindOf(status: 400 | 404 | 405 | 414): RefusalKind {
	switch (status) {
		case 400:
		case 405:
			return 'malformed';
		case 404:
			return 'probe';
		case 414:
			return 'too-large';
	}
}

const one = (header: string | string[] | undefined): string | null =>
	typeof header === 'string' ? header : null;

/** What the address guard needs of a request nothing has looked at yet. */
export function rawVisit(request: IncomingMessage): RawVisit {
	const forwarded = request.headers['x-forwarded-for'];
	return {
		connection: request.socket.remoteAddress,
		forwardedFor: Array.isArray(forwarded) ? forwarded.join(', ') : (forwarded ?? null),
		path: (request.url ?? '').split('?', 1)[0] ?? '',
		hasSessionCookie: request.headers.cookie?.includes('bmuster_session=') === true,
		crossSite: isFromAnotherSite({
			host: request.headers.host ?? null,
			fetchSite: one(request.headers['sec-fetch-site']),
			from: request.headers.origin ?? request.headers.referer ?? null
		})
	};
}

function statusFor(request: IncomingMessage): 400 | 403 | 404 | 405 | 414 | undefined {
	const watch = addressWatch();
	if (watch?.turnsAway(rawVisit(request)) === true) {
		return 403;
	}
	const answer = lookAt(request.method, request.url);
	if (answer.kind === 'pass') {
		return undefined;
	}
	watch?.rawRefused(rawVisit(request), kindOf(answer.status));
	return answer.status;
}

/** The app's handler behind the gate. */
export function gated(handler: RequestListener): RequestListener {
	return (request: IncomingMessage, response: ServerResponse) => {
		const status = statusFor(request);
		if (status === undefined) {
			handler(request, response);
			return;
		}
		const words = WORDS[status];
		response.writeHead(status, {
			'content-length': words.length,
			'content-type': 'text/plain; charset=utf-8',
			'x-content-type-options': 'nosniff',
			connection: 'close'
		});
		response.end(words);
	};
}

/**
 * How long a client may take to send its headers: a browser needs well under a second, and a
 * connection that drips them out keeps a place others need. The rest of a request has Node's own
 * limit of 5 minutes, which a piece of a file on a slow line can need.
 */
export const HEADERS_TIMEOUT_MS = 20_000;

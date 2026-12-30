import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';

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
	404: 'Not found',
	405: 'Method not allowed',
	414: 'Address too long'
} as const;

/** The app's handler behind the gate. */
export function gated(handler: RequestListener): RequestListener {
	return (request: IncomingMessage, response: ServerResponse) => {
		const answer = lookAt(request.method, request.url);
		if (answer.kind === 'pass') {
			handler(request, response);
			return;
		}
		const words = WORDS[answer.status];
		response.writeHead(answer.status, {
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

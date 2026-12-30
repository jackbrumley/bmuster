import { error, type RequestEvent } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { noteRefused } from './note-refusal.ts';
import { refuseRequest } from './refuse-request.ts';

/**
 * The most one request may send (SPEC-ADMIN-SAFETY part 14): **security work**. adapter-node has one
 * limit for the whole server, which must fit a piece of a file; everything else needs far less, and
 * a stranger almost nothing. Checked before anything reads the body.
 */
const KB = 1024;
const STRANGER_BYTES = 64 * KB;
const USUAL_BYTES = 1024 * KB;
/** An 8 MB piece and its framing; the same as BODY_SIZE_LIMIT. */
const FILE_PIECE_BYTES = 16 * 1024 * KB;

const FILE_PIECES: ReadonlySet<string> = new Set([
	'/api/machines/[id]/files/upload',
	'/api/machines/[id]/session-files/send'
]);

/** Pages and endpoints that answer people who are not signed in. */
const STRANGERS = /^\/(?:login|setup|invite|auth|oauth|join|s)(?:\/|$)/;

/** By the route, not the address as typed: an address can be written in more than one way. */
export function bodyLimitOf(routeId: string | null): number {
	if (routeId === null || STRANGERS.test(routeId)) {
		return STRANGER_BYTES;
	}
	return FILE_PIECES.has(routeId) ? FILE_PIECE_BYTES : USUAL_BYTES;
}

const TOO_LARGE = 'That is more than this address accepts in one request.';

/** SvelteKit's own 413, so whoever reads the body answers with it instead of logging a fault. */
function tooLarge(): unknown {
	try {
		error(413, TOO_LARGE);
	} catch (refusal) {
		return refusal;
	}
}

/** A body sent without saying how long it is, cut off once it passes the limit. */
function capped(
	request: Request,
	body: ReadableStream<Uint8Array>,
	limit: number,
	passed: () => void
): Request {
	let seen = 0;
	const init: RequestInit & { duplex: 'half' } = {
		body: body.pipeThrough(
			new TransformStream<Uint8Array, Uint8Array>({
				transform(chunk, controller) {
					seen += chunk.byteLength;
					if (seen > limit) {
						passed();
						controller.error(tooLarge());
					} else {
						controller.enqueue(chunk);
					}
				}
			})
		),
		duplex: 'half'
	};
	return new Request(request, init);
}

function withinLimit(event: RequestEvent): boolean {
	const limit = bodyLimitOf(event.route.id);
	const length = event.request.headers.get('content-length');
	if (length !== null) {
		// Node itself reads no more than the length the request gave. Not a number: refused.
		return Number(length) <= limit;
	}
	const { body } = event.request;
	if (body !== null) {
		// Read-only to our own code, like the client address (client-address.ts).
		Object.defineProperty(event, 'request', {
			value: capped(event.request, body, limit, () => {
				noteRefused(event, 'too-large');
			})
		});
	}
	return true;
}

export const bodyLimit: Handle = ({ event, resolve }) => {
	if (withinLimit(event)) {
		return resolve(event);
	}
	noteRefused(event, 'too-large');
	return refuseRequest(event, 413, TOO_LARGE);
};

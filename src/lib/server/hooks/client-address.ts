import type { RequestEvent } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { traceClient, type ClientTrace } from '#lib/domain/settings/client-address.ts';
import type { Arrival } from '#lib/domain/settings/hosting.ts';
import { database } from '../database/app-database.ts';
import { trustedRanges } from '../services/settings/trusted-proxies.ts';

/**
 * Who is asking (SPEC-PROXY rule 3): **security work**. Runs before every other hook and gives the
 * event the worked-out address, so every caller of `event.getClientAddress()` has it and none can
 * forget to. Nothing else reads X-Forwarded-For.
 */
const traces = new WeakMap<Request, ClientTrace>();
/** The same by event: the body limit gives an event another Request (body-limit.ts). */
const byEvent = new WeakMap<RequestEvent, ClientTrace>();
/** The proxy that passed a request on, for guidance only (SPEC-ADMIN-GUIDANCE). */
const proxies = new WeakMap<Request, string>();

export const clientAddress: Handle = ({ event, resolve }) => {
	const connection = event.getClientAddress();
	const forwardedFor = event.request.headers.get('x-forwarded-for');
	const trace = traceClient(connection, forwardedFor, trustedRanges(database));
	traces.set(event.request, trace);
	byEvent.set(event, trace);
	if (forwardedFor !== null) {
		proxies.set(event.request, connection.replace(/^::ffff:(?=[\d.]+$)/i, ''));
	}
	// The property is read-only to our own code; copies of the event SvelteKit makes keep this one.
	Object.defineProperty(event, 'getClientAddress', { value: () => trace.address });
	return resolve(event);
};

/** The address recorded for this request, and what its header says lies behind it. */
export function clientTrace(event: RequestEvent): ClientTrace {
	const trace = traces.get(event.request) ?? byEvent.get(event);
	if (trace === undefined) {
		throw new Error('The client address hook did not run for this request (hooks.server.ts)');
	}
	return trace;
}

/**
 * How the request got here, to tell an admin what a change means for their own way in. Anyone can
 * send the header, so nothing that decides access may use this.
 */
export function arrival(event: RequestEvent): Arrival {
	const proxy = proxies.get(event.request);
	return proxy === undefined
		? { kind: 'direct', host: event.url.host }
		: { kind: 'proxy', address: proxy };
}

import type { RequestEvent } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { traceClient, type ClientTrace } from '#lib/domain/settings/client-address.ts';
import { database } from '../database/app-database.ts';
import { trustedRanges } from '../services/settings/trusted-proxies.ts';

/**
 * Who is asking (SPEC-PROXY rule 3): **security work**. Runs before every other hook and gives the
 * event the worked-out address, so every caller of `event.getClientAddress()` has it and none can
 * forget to. Nothing else reads X-Forwarded-For.
 */
const traces = new WeakMap<Request, ClientTrace>();

export const clientAddress: Handle = ({ event, resolve }) => {
	const trace = traceClient(
		event.getClientAddress(),
		event.request.headers.get('x-forwarded-for'),
		trustedRanges(database)
	);
	traces.set(event.request, trace);
	// The property is read-only to our own code; copies of the event SvelteKit makes keep this one.
	Object.defineProperty(event, 'getClientAddress', { value: () => trace.address });
	return resolve(event);
};

/** The address recorded for this request, and what its header says lies behind it. */
export function clientTrace(event: RequestEvent): ClientTrace {
	const trace = traces.get(event.request);
	if (trace === undefined) {
		throw new Error('The client address hook did not run for this request (hooks.server.ts)');
	}
	return trace;
}

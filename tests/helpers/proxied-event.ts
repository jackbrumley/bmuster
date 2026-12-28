import type { RequestEvent } from '@sveltejs/kit';
import { clientAddress } from '#lib/server/hooks/client-address.ts';
import type { ConsoleUser } from '#lib/domain/users/user.ts';

/** How a request reaches the server: who opened the connection, and what its header says. */
export type Arrival = { connection: string; forwardedFor: string | null };

type Seen = { user: ConsoleUser | null; form: Record<string, string> };

/**
 * Runs `use` with the event as every page and route gets it: after the client address hook, for a
 * request that arrived like this (SPEC-PROXY).
 */
export async function arriving<R>(
	arrival: Arrival,
	seen: Seen,
	use: (event: RequestEvent) => R
): Promise<Awaited<R>> {
	const url = new URL('https://bmuster.test/');
	const body = new URLSearchParams(seen.form);
	const partial: Pick<
		RequestEvent,
		'request' | 'url' | 'getClientAddress' | 'locals' | 'cookies' | 'params'
	> = {
		url,
		request: new Request(url, {
			method: 'POST',
			body,
			headers: arrival.forwardedFor === null ? {} : { 'x-forwarded-for': arrival.forwardedFor }
		}),
		getClientAddress: () => arrival.connection,
		locals: {
			session: seen.user === null ? { kind: 'none' } : { kind: 'signed-in', user: seen.user }
		},
		cookies: {
			get: () => undefined,
			getAll: () => [],
			set: () => undefined,
			delete: () => undefined,
			parse: () => ({ name: '', value: '' }),
			serialize: () => ''
		},
		params: {}
	};
	const event = partial as RequestEvent;
	let result: { value: Awaited<R> } | undefined;
	await clientAddress({
		event,
		resolve: async () => {
			result = { value: await use(event) };
			return new Response();
		}
	});
	if (result === undefined) throw new Error('The hook did not go on with the request');
	return result.value;
}

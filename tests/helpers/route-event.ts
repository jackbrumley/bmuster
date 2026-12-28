import type { RequestEvent } from '@sveltejs/kit';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import { SESSION_COOKIE } from '#lib/server/services/auth/sessions.ts';
import { CLIENT } from './people.ts';

/** The parts of a signed-in person's request that route handlers read. */
export function eventFor(
	user: ConsoleUser,
	request: {
		params: Record<string, string>;
		token: string | undefined;
		method: string;
		query: string;
		body: unknown;
	}
): unknown {
	const url = new URL(`https://bmuster.test/api${request.query}`);
	const cookies: Pick<RequestEvent['cookies'], 'get' | 'set' | 'delete'> = {
		get: (name) => (name === SESSION_COOKIE ? request.token : undefined),
		set: () => undefined,
		delete: () => undefined
	};
	const sent = request.body === undefined ? null : JSON.stringify(request.body);
	return {
		locals: { session: { kind: 'signed-in', user } },
		params: request.params,
		url,
		cookies,
		getClientAddress: () => CLIENT.ip,
		request: new Request(url, { method: request.method, body: sent })
	};
}

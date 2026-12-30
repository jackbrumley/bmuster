import type { RequestEvent } from '@sveltejs/kit';
import { withRecheckSchema } from '#lib/schemas/auth/recheck.ts';
import { database } from '../database/app-database.ts';
import { env } from '../env.ts';
import { recheckRefusal, type RecheckRefused } from '../services/auth/recheck.ts';
import { SESSION_COOKIE } from '../services/auth/sessions.ts';
import type { SessionContext } from './checks.ts';

/** A refusal as JSON: its message, and what to ask the person for when that is why (SPEC-RECHECK A5). */
export function refusalReply(
	refusal: RecheckRefused | { kind: 'refused'; status: number; message: string }
): Response {
	const { message, status } = refusal;
	return Response.json(
		refusal.kind === 'recheck' ? { message, recheck: refusal.needed } : { message },
		{ status }
	);
}

/**
 * A security change (SPEC-RECHECK A3, RC11): the person proves it is them in this very request, or
 * did within 10 minutes in this browser session, before the handler sees it. Inside
 * `route.admin`, which checks who they are first:
 *
 * ```ts
 * export const DELETE: RequestHandler = route.admin(rechecked(({ params }, { user }) => …));
 * ```
 *
 * `asks` looks at the body when only some of a route's requests are security changes; it must
 * answer true for anything it does not know. recheck-routes.test.ts lists every such route.
 */
export function rechecked<E extends RequestEvent>(
	handler: (event: E, context: SessionContext) => Response | Promise<Response>,
	asks: (body: unknown) => boolean = () => true
): (event: E, context: SessionContext) => Promise<Response> {
	return async (event, context) => {
		// A copy, because the handler reads the body itself. Not JSON: no answer was given.
		const body: unknown = await event.request
			.clone()
			.json()
			.catch(() => undefined);
		if (asks(body)) {
			const given = withRecheckSchema.safeParse(body);
			const refusal = await recheckRefusal(
				{
					database,
					secretsKey: env.secretsKey,
					user: context.user,
					sessionToken: event.cookies.get(SESSION_COOKIE) ?? '',
					ip: event.getClientAddress(),
					now: Date.now()
				},
				'change',
				given.success ? given.data.recheck : { kind: 'none' }
			);
			if (refusal !== undefined) {
				return refusalReply(refusal);
			}
		}
		return handler(event, context);
	};
}

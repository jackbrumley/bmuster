import { linkProviderRequestSchema } from '#lib/schemas/auth/providers.ts';
import { database } from '#lib/server/database/app-database.ts';
import { env } from '#lib/server/env.ts';
import { refusalReply } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import {
	FLOW_COOKIE,
	flowCookieOptions,
	startOidcLink
} from '#lib/server/services/auth/oidc-sign-in.ts';
import { discoverForSignIn } from '#lib/server/services/auth/provider-discovery.ts';
import { SESSION_COOKIE } from '#lib/server/services/auth/sessions.ts';
import { invalidRequest, readJson } from '../../../../replies.server.ts';
import type { RequestHandler } from './$types';

/**
 * POST /api/account/providers/<id>/link: starts linking a provider to the signed-in person
 * (SPEC-PHONE-SESSIONS part G), after a recent sign-in. A POST, so the origin hook refuses it
 * from another site; the page then goes to the address in the reply.
 */
export const POST: RequestHandler = route.user(async (event, { user }) => {
	const parsed = linkProviderRequestSchema.safeParse(await readJson(event.request));
	if (!parsed.success) {
		return invalidRequest(parsed.error);
	}
	const token = event.cookies.get(SESSION_COOKIE);
	if (token === undefined) {
		return Response.json({ message: 'Sign in again.' }, { status: 401 });
	}
	const started = await startOidcLink(
		database,
		event.params.id,
		{
			secretsKey: env.secretsKey,
			redirectUri: `${event.url.origin}/auth/oidc/${event.params.id}/callback`,
			discover: discoverForSignIn,
			person: {
				user,
				sessionToken: token,
				ip: event.getClientAddress(),
				recheck: parsed.data.recheck
			}
		},
		Date.now()
	);
	if (started.kind !== 'redirect') {
		return refusalReply(started);
	}
	event.cookies.set(FLOW_COOKIE, started.flowCookie, flowCookieOptions());
	return Response.json({ authorizationUrl: started.authorizationUrl.toString() });
});

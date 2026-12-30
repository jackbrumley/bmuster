import { redirect } from '@sveltejs/kit';
import { safeReturnPath } from '#lib/domain/auth/return-path.ts';
import { database } from '#lib/server/database/app-database.ts';
import { env } from '#lib/server/env.ts';
import { page } from '#lib/server/guards/page.ts';
import { signInClient } from '#lib/server/services/auth/client.ts';
import {
	completeOidc,
	FLOW_COOKIE,
	FLOW_COOKIE_PATH
} from '#lib/server/services/auth/oidc-sign-in.ts';
import { discoverForSignIn } from '#lib/server/services/auth/provider-discovery.ts';
import type { SignInNext } from '#lib/server/services/auth/sign-in-steps.ts';
import { continueSignIn } from '../../../../login/sign-in-next.server.ts';
import type { PageServerLoad } from './$types';

/**
 * GET /auth/oidc/<id>/callback: the provider sends the browser back here.
 * A sign-in signs in, or goes to the two-factor step, and moves on; a link started from Account goes back there
 * without a new session (SPEC-PHONE-SESSIONS part G). A refusal shows its plain message (the
 * reason is in the audit log).
 */
export const load: PageServerLoad = page.public(async (event) => {
	const flowCookie = event.cookies.get(FLOW_COOKIE);
	event.cookies.delete(FLOW_COOKIE, { path: FLOW_COOKIE_PATH });
	const { session } = event.locals;
	const result = await completeOidc(
		database,
		event.params.id,
		{
			secretsKey: env.secretsKey,
			currentUrl: event.url,
			flowCookie,
			discover: discoverForSignIn,
			client: signInClient(event),
			signedIn: session.kind === 'signed-in' ? session.user : undefined
		},
		Date.now()
	);
	if (result.kind === 'refused') {
		return { message: result.message, purpose: result.purpose };
	}
	if (result.kind === 'linked') {
		redirect(303, '/account');
	}
	const next: SignInNext =
		result.kind === 'signed-in'
			? { kind: 'session', session: result.session }
			: { kind: 'challenge', challenge: result.challenge };
	continueSignIn(event.cookies, next, safeReturnPath(result.returnTo));
});

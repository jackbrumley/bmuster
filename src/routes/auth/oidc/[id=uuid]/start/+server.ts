import { error, redirect } from '@sveltejs/kit';
import { safeReturnPath } from '#lib/domain/auth/return-path.ts';
import { database } from '#lib/server/database/app-database.ts';
import { env } from '#lib/server/env.ts';
import { route } from '#lib/server/guards/route.ts';
import {
	FLOW_COOKIE,
	flowCookieOptions,
	startOidcSignIn
} from '#lib/server/services/auth/oidc-sign-in.ts';
import { discoverForSignIn } from '#lib/server/services/auth/provider-discovery.ts';
import type { RequestHandler } from './$types';

/** GET /auth/oidc/<id>/start: off to the provider, with PKCE, state and nonce (SPEC-SIGN-IN S10). */
export const GET: RequestHandler = route.public(async ({ params, url, cookies }) => {
	const result = await startOidcSignIn(
		database,
		params.id,
		{
			secretsKey: env.secretsKey,
			redirectUri: `${url.origin}/auth/oidc/${params.id}/callback`,
			returnTo: safeReturnPath(url.searchParams.get('returnTo')),
			remember: url.searchParams.get('remember') === '1',
			discover: discoverForSignIn
		},
		Date.now()
	);
	if (result.kind === 'refused') {
		error(result.status, result.message);
	}
	cookies.set(FLOW_COOKIE, result.flowCookie, flowCookieOptions());
	// SvelteKit refuses to leave this site unless the other one is named.
	redirect(303, result.authorizationUrl, { external: [result.authorizationUrl.origin] });
});

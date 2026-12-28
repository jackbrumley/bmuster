import { redirect } from '@sveltejs/kit';
import { database } from '#lib/server/database/app-database.ts';
import { route } from '#lib/server/guards/route.ts';
import { SESSION_COOKIE, signOut } from '#lib/server/services/auth/sessions.ts';
import { sessionRelay } from '#lib/server/services/sessions/relay.ts';
import { reviewAllSessions } from '#lib/server/services/sessions/session-access.ts';
import type { RequestHandler } from './$types';

/** POST /logout: ends this session (SPEC-SIGN-IN S6). Sent by the sign-out form in the console frame. */
export const POST: RequestHandler = route.user(({ cookies }, { user }) => {
	const token = cookies.get(SESSION_COOKIE);
	if (token !== undefined) {
		const now = Date.now();
		signOut(database, token, user.id, user.email, now);
		// With no console session left, their remote sessions end too (SPEC-PHONE-SESSIONS part C).
		reviewAllSessions(database, sessionRelay(), now);
	}
	cookies.delete(SESSION_COOKIE, { path: '/' });
	redirect(303, '/login');
});

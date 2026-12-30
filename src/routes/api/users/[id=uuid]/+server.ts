import { updateUserRequestSchema } from '#lib/schemas/users/users.ts';
import { database } from '#lib/server/database/app-database.ts';
import { rechecked } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import { setPassword } from '#lib/server/services/users/member-password.ts';
import {
	disableUser,
	enableUser,
	setDetails,
	setRole,
	type UserChange
} from '#lib/server/services/users/users.ts';
import { setOwnPassword } from '#lib/server/services/auth/own-password.ts';
import { useProviderOnly } from '#lib/server/services/auth/provider-only.ts';
import { SESSION_COOKIE } from '#lib/server/services/auth/sessions.ts';
import { endIneligibleGrants } from '#lib/server/services/oauth/grants.ts';
import { sessionRelay } from '#lib/server/services/sessions/relay.ts';
import { reviewAllSessions } from '#lib/server/services/sessions/session-access.ts';
import { sweepShareLinks } from '#lib/server/services/share-links/share-links.ts';
import { invalidRequest, readJson } from '../../replies.server.ts';
import type { RequestHandler } from './$types';

/** Everything here asks who is there, but your own password: that takes the current one (SPEC-RECHECK A3). */
function isSecurityChange(body: unknown): boolean {
	return updateUserRequestSchema.safeParse(body).data?.action !== 'set-own-password';
}

/** PATCH /api/users/<id>: change name and email, role, disable, enable, reset a member's password (SPEC-SIGN-IN S12) or change your own (SPEC-PHONE-SESSIONS part G). */
export const PATCH: RequestHandler = route.admin(
	rechecked(async (event, { user }) => {
		const { params } = event;
		const parsed = updateUserRequestSchema.safeParse(await readJson(event.request));
		if (!parsed.success) {
			return invalidRequest(parsed.error);
		}
		const now = Date.now();
		const by = { userId: user.id, ip: event.getClientAddress() };
		let result: UserChange;
		switch (parsed.data.action) {
			case 'set-details':
				result = setDetails(
					database,
					by,
					params.id,
					{ name: parsed.data.name, email: parsed.data.email },
					now
				);
				break;
			case 'set-role':
				result = setRole(database, by, params.id, parsed.data.role, now);
				break;
			case 'disable':
				result = disableUser(database, by, params.id, now);
				// A disabled person's AI assistants are disconnected at once (SPEC-MCP M9).
				endIneligibleGrants(database, now);
				break;
			case 'enable':
				result = enableUser(database, by, params.id, now);
				break;
			case 'set-password':
				result = await setPassword(database, by, params.id, parsed.data.password, now);
				break;
			case 'set-own-password': {
				const token = event.cookies.get(SESSION_COOKIE);
				if (token === undefined) {
					return Response.json({ message: 'Sign in again.' }, { status: 401 });
				}
				if (params.id !== user.id) {
					return Response.json(
						{ message: 'This changes only your own password.' },
						{ status: 403 }
					);
				}
				result = await setOwnPassword(
					database,
					{
						token,
						userId: user.id,
						current: parsed.data.current,
						password: parsed.data.password,
						ip: by.ip
					},
					now
				);
				break;
			}
			case 'use-provider-only':
				result = useProviderOnly(
					database,
					{ ...by, token: event.cookies.get(SESSION_COOKIE) ?? '' },
					params.id,
					now
				);
				break;
		}
		// Their running sessions end at once if this took their access or sign-in away (SPEC-PHONE-SESSIONS part C).
		reviewAllSessions(database, sessionRelay(), now);
		sweepShareLinks(database, sessionRelay(), now);
		return result.kind === 'done'
			? Response.json({ user: result.user })
			: Response.json({ message: result.message }, { status: result.status });
	}, isSecurityChange)
);

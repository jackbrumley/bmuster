import type { RequestEvent } from '@sveltejs/kit';
import { database } from '#lib/server/database/app-database.ts';
import { env } from '#lib/server/env.ts';
import type { SessionContext } from '#lib/server/guards/checks.ts';
import { SESSION_COOKIE } from '#lib/server/services/auth/sessions.ts';
import type { FileDecider, FileDecision } from '#lib/server/services/risk/decide-file-action.ts';

/** What deciding a held file action needs from an admin's request (SPEC-RISKY-ACTIONS). */
export function fileDecider(event: RequestEvent, { user }: SessionContext): FileDecider {
	return {
		database,
		secretsKey: env.secretsKey,
		user,
		// The session hook already proved this cookie; the recent sign-in check reads its times.
		sessionToken: event.cookies.get(SESSION_COOKIE) ?? '',
		ip: event.getClientAddress(),
		now: Date.now()
	};
}

export function fileDecisionReply(decision: FileDecision): Response {
	return decision.kind === 'decided'
		? Response.json({ requestId: decision.requestId })
		: Response.json({ message: decision.message }, { status: decision.status });
}

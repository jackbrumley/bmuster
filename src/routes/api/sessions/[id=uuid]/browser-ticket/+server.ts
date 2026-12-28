import { database } from '#lib/server/database/app-database.ts';
import { route } from '#lib/server/guards/route.ts';
import { sessionRelay } from '#lib/server/services/sessions/relay.ts';
import { browserTicketFor } from '#lib/server/services/sessions/sessions.ts';
import type { RequestHandler } from './$types';

/**
 * POST /api/sessions/<id>/browser-ticket: a fresh single-use ticket so a
 * reloaded page reattaches to its own running session (AGENTS.md §13), or
 * how the session ended once it is over. Someone who may no longer have the
 * session gets no ticket, and it ends (SPEC-PHONE-SESSIONS C5).
 */
export const POST: RequestHandler = route.user(({ params }, { user }) =>
	Response.json(browserTicketFor(database, sessionRelay(), user, params.id, Date.now()))
);

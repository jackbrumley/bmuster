import { route } from '#lib/server/guards/route.ts';
import type { RequestHandler } from './$types';

/**
 * GET /api/live/session: whether the server answers this person now. A page asks before it loads
 * its data again by itself, since a page load that fails replaces the page (SPEC-LIVE LV2).
 */
export const GET: RequestHandler = route.user(() => Response.json({ kind: 'signed-in' }));

/**
 * POST /api/live/session: somebody is using the page. What an open page asks by itself does not
 * keep a session from running out (session.ts), so the page says when there was a key or a click.
 */
export const POST: RequestHandler = route.user(() => Response.json({ kind: 'signed-in' }));

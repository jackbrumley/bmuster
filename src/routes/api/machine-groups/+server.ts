import { rechecked } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import { createGroupHandler } from '../groups.server.ts';
import type { RequestHandler } from './$types';

/** POST /api/machine-groups: make a group (admins; SPEC-ACCESS). */
export const POST: RequestHandler = route.admin(
	rechecked(({ request }, context) => createGroupHandler('machine', request, context))
);

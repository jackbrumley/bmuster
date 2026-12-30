import { addressRequestSchema } from '#lib/schemas/security/address-rules.ts';
import { database } from '#lib/server/database/app-database.ts';
import { rechecked } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import { unblockAddress } from '#lib/server/services/security/address-rules.ts';
import { invalidRequest, readJson } from '../../../replies.server.ts';
import { addressReply } from '../address-reply.server.ts';
import type { RequestHandler } from './$types';

/** POST /api/settings/addresses/unblock: ends the running blocks of an address or range. */
export const POST: RequestHandler = route.admin(
	rechecked(async (event, { user }) => {
		const parsed = addressRequestSchema.safeParse(await readJson(event.request));
		if (!parsed.success) {
			return invalidRequest(parsed.error);
		}
		const now = Date.now();
		const source = { kind: 'user', userId: user.id, ip: event.getClientAddress() } as const;
		return addressReply(unblockAddress(database, source, parsed.data.range, now), now);
	})
);

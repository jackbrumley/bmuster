import {
	addressRequestSchema,
	addressRuleRequestSchema
} from '#lib/schemas/security/address-rules.ts';
import { database } from '#lib/server/database/app-database.ts';
import { rechecked } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import {
	addressActivity,
	removeAddressRule,
	saveAddressRule
} from '#lib/server/services/security/address-rules.ts';
import { invalidRequest, readJson } from '../../replies.server.ts';
import { addressReply } from './address-reply.server.ts';
import type { RequestHandler } from './$types';

/** GET /api/settings/addresses: refused requests, running blocks and the rules (admins). */
export const GET: RequestHandler = route.admin(() =>
	Response.json(addressActivity(database, Date.now()))
);

/** PUT /api/settings/addresses: always allows or always blocks an address or range (SPEC-SECURITY-TAB 3). */
export const PUT: RequestHandler = route.admin(
	rechecked(async (event, { user }) => {
		const parsed = addressRuleRequestSchema.safeParse(await readJson(event.request));
		if (!parsed.success) {
			return invalidRequest(parsed.error);
		}
		const now = Date.now();
		const source = { kind: 'user', userId: user.id, ip: event.getClientAddress() } as const;
		return addressReply(saveAddressRule(database, source, parsed.data, now), now);
	})
);

/** DELETE /api/settings/addresses: removes a rule. */
export const DELETE: RequestHandler = route.admin(
	rechecked(async (event, { user }) => {
		const parsed = addressRequestSchema.safeParse(await readJson(event.request));
		if (!parsed.success) {
			return invalidRequest(parsed.error);
		}
		const now = Date.now();
		const source = { kind: 'user', userId: user.id, ip: event.getClientAddress() } as const;
		return addressReply(removeAddressRule(database, source, parsed.data.range, now), now);
	})
);

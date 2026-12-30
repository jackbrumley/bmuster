import { enrolRequestSchema } from '#lib/schemas/agents/agent-protocol.ts';
import { database } from '#lib/server/database/app-database.ts';
import { env } from '#lib/server/env.ts';
import { isRefusal, refuse, refusalResponse } from '#lib/server/services/agents/agent-refusal.ts';
import { enrolMachine } from '#lib/server/services/agents/enrolment.ts';
import { serverKey } from '#lib/server/services/agents/server-keys.ts';
import { route } from '#lib/server/guards/route.ts';
import { requestLimiter } from '#lib/server/services/limits/request-limits.ts';
import { serverLog } from '#lib/server/services/logs/server-log.ts';
import { readJson } from '../../../api/replies.server.ts';
import type { RequestHandler } from './$types';

/** Only refused codes count: a roll-out joins hundreds of machines from one address. */
const refusedCodes = requestLimiter({ max: 30, windowMs: 10 * 60_000 });

/** POST /agent/v1/enrol: a machine joins with a join code (SPEC-ENROLMENT 4); the code is its credential. */
export const POST: RequestHandler = route.public(async ({ request, getClientAddress }) => {
	const now = Date.now();
	const address = getClientAddress();
	if (refusedCodes.spent(address, now)) {
		// No `reason`: to an agent, that would mean the code itself was refused.
		return Response.json(
			{ message: 'Too many wrong join codes from this address. Try again in 10 minutes.' },
			{ status: 429 }
		);
	}
	const parsed = enrolRequestSchema.safeParse(await readJson(request));
	if (!parsed.success) {
		return refusalResponse(refuse('bad-request', 'The enrolment request is not valid.'));
	}
	const key = serverKey(database, env.secretsKey, now);
	const result = enrolMachine(database, parsed.data, key.publicKeyBase64, now);
	if (isRefusal(result)) {
		refusedCodes.take(address, now);
		serverLog('warn', 'agents', `Refused a join code from ${address}: ${result.reason}.`);
		return refusalResponse(result);
	}
	return Response.json(result);
});

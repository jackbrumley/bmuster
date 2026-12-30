import { denyRequestSchema } from '#lib/schemas/commands/approvals.ts';
import { route } from '#lib/server/guards/route.ts';
import { denyFileAction } from '#lib/server/services/risk/decide-file-action.ts';
import { invalidRequest, readJson } from '../../../../replies.server.ts';
import { fileDecider, fileDecisionReply } from '../../file-decider.server.ts';
import type { RequestHandler } from './$types';

/** POST /api/approvals/file-actions/<id>/deny: nothing happens on the machine. */
export const POST: RequestHandler = route.admin(async (event, session) => {
	const parsed = denyRequestSchema.safeParse(await readJson(event.request));
	if (!parsed.success) {
		return invalidRequest(parsed.error);
	}
	return fileDecisionReply(
		denyFileAction(fileDecider(event, session), event.params.id, parsed.data.note)
	);
});

import { approveFileActionSchema } from '#lib/schemas/commands/approvals.ts';
import { route } from '#lib/server/guards/route.ts';
import { approveFileAction } from '#lib/server/services/risk/decide-file-action.ts';
import { invalidRequest, readJson } from '../../../../replies.server.ts';
import { fileDecider, fileDecisionReply } from '../../file-decider.server.ts';
import type { RequestHandler } from './$types';

/**
 * POST /api/approvals/file-actions/<id>/approve (SPEC-RISKY-ACTIONS RA3, RA5): another admin lets
 * a held file action go ahead once. Who may, and with what proof, is checked in the service.
 */
export const POST: RequestHandler = route.admin(async (event, session) => {
	const parsed = approveFileActionSchema.safeParse(await readJson(event.request));
	if (!parsed.success) {
		return invalidRequest(parsed.error);
	}
	return fileDecisionReply(
		await approveFileAction(fileDecider(event, session), event.params.id, parsed.data.recheck)
	);
});

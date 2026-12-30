import { error } from '@sveltejs/kit';
import { page } from '#lib/server/guards/page.ts';
import { fileActionView, settledFileAction } from '#lib/server/services/risk/decide-file-action.ts';
import { fileDecider } from '../../../../api/approvals/file-actions/file-decider.server.ts';
import type { PageServerLoad } from './$types';

/** A held file action (SPEC-RISKY-ACTIONS), for an admin who may decide it, or how it ended. */
export const load: PageServerLoad = page.admin((event, session) => {
	const decider = fileDecider(event, session);
	const view = fileActionView(decider, event.params.id);
	if (view !== undefined) {
		return { state: 'waiting' as const, ...view };
	}
	const outcome = settledFileAction(decider, event.params.id);
	if (outcome === undefined) {
		error(404, 'This request is not waiting any more, or is not yours to decide.');
	}
	return { state: 'settled' as const, outcome };
});

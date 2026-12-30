import { refreshAll } from '$app/navigation';
import { resolve } from '$app/paths';
import { liveSessionReplySchema } from '#lib/schemas/auth/live-session.ts';
import { apiRequest } from '#lib/utils/api-client.ts';
import { createRefresher } from './refresher.ts';

/** Whether a page load will get an answer. */
async function serverAnswers(): Promise<boolean> {
	const result = await apiRequest({
		method: 'GET',
		url: resolve('/api/live/session'),
		body: undefined,
		reply: liveSessionReplySchema
	});
	if (!result.ok && result.status === 403) {
		// Paused meanwhile: opened again, the page says so (SPEC-RISKY-ACTIONS).
		location.reload();
	}
	// Signed out: the page load goes to the sign-in page.
	return result.ok || result.status === 401;
}

const refresher = createRefresher(serverAnswers, refreshAll);

/** Loads the open page's data again, soon: every automatic refresh goes through here (SPEC-LIVE). */
export const refreshPage = refresher.ask;

/** Tells it that the person is on the way to another page, and when that is over. */
export const holdRefresh = refresher.hold;

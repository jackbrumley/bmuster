import { LIVE_EVENT, liveEventSchema } from '#lib/schemas/commands/approvals.ts';
import { apiEvents } from '#lib/utils/api-client.ts';
import { resumableStream } from './resumable-stream.ts';

/**
 * The console's live channel in the browser (`GET /api/live`, SPEC-LIVE): one stream per visible
 * tab, opened by the console frame and by the pop-out window. When anything changed, the page
 * loads its data again, so every page, tab and person shows what the server has now and nothing
 * keeps a copy. Follows the channel until the returned function is called.
 */
export function connectLive(url: string, refresh: () => void): () => void {
	return resumableStream(
		(handlers) =>
			apiEvents({
				url,
				event: LIVE_EVENT,
				reply: liveEventSchema,
				onEvent: refresh,
				...handlers
			}),
		refresh
	);
}

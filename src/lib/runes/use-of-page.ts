import { resolve } from '$app/paths';
import { liveSessionReplySchema } from '#lib/schemas/auth/live-session.ts';
import { apiRequest } from '#lib/utils/api-client.ts';

/**
 * Tells the server that somebody is using this page: an open page loads its data again by itself,
 * and that must not keep the session of an unattended computer from running out (SPEC-LIVE LV6).
 */
const TELL_EVERY_MS = 5 * 60_000;

/** Listens until the returned function is called (from `onMount`). */
export function tellOfUse(): () => void {
	// Opening the page counted already.
	let told = performance.now();
	const used = (): void => {
		if (performance.now() - told < TELL_EVERY_MS) {
			return;
		}
		told = performance.now();
		void apiRequest({
			method: 'POST',
			url: resolve('/api/live/session'),
			body: {},
			reply: liveSessionReplySchema
		});
	};
	const kinds = ['pointerdown', 'keydown'] as const;
	for (const kind of kinds) {
		window.addEventListener(kind, used, { capture: true, passive: true });
	}
	return () => {
		for (const kind of kinds) {
			window.removeEventListener(kind, used, { capture: true });
		}
	};
}

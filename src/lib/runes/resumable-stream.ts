/**
 * Keeps a page's event stream going (SPEC-PRESENCE P12, SPEC-LIVE LV3). A hidden page has none: a
 * browser allows few connections to one server, and phones cut them anyway. Shown again, or back
 * on the network, the page opens a fresh stream and reloads once, since it missed what was sent.
 * While the server refuses the stream, the page reloads and tries for one every 15 seconds.
 */
const FALLBACK_REFRESH_MS = 15_000;

export type StreamHandlers = {
	/** The stream is there, for the first time or again: `again` after a break. */
	onOpen: (again: boolean) => void;
	onFailure: () => void;
};

/** `open` starts the stream and returns its stop. Returns the stop of it all (from `onMount`). */
export function resumableStream(
	open: (handlers: StreamHandlers) => () => void,
	refresh: () => void
): () => void {
	let fallback: ReturnType<typeof setInterval> | undefined;
	let stopStream: (() => void) | undefined;
	const endFallback = (): void => {
		clearInterval(fallback);
		fallback = undefined;
	};
	const start = (): void => {
		stopStream?.();
		stopStream = open({
			onOpen: (again) => {
				endFallback();
				if (again) {
					refresh();
				}
			},
			onFailure: () => {
				fallback ??= setInterval(() => {
					refresh();
					start();
				}, FALLBACK_REFRESH_MS);
			}
		});
	};
	const stop = (): void => {
		stopStream?.();
		stopStream = undefined;
		endFallback();
	};
	const resume = (): void => {
		if (document.visibilityState === 'hidden') {
			return;
		}
		stop();
		start();
		refresh();
	};
	const onVisibility = (): void => {
		if (document.visibilityState === 'hidden') {
			stop();
		} else if (stopStream === undefined) {
			resume();
		}
	};
	if (document.visibilityState !== 'hidden') {
		start();
	}
	document.addEventListener('visibilitychange', onVisibility);
	window.addEventListener('online', resume);
	return () => {
		stop();
		document.removeEventListener('visibilitychange', onVisibility);
		window.removeEventListener('online', resume);
	};
}

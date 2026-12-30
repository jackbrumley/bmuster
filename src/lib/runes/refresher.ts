/**
 * Loading a page's data again (SPEC-LIVE LV2), for every reason there is to: one load at a time,
 * at once and then at most every 3 seconds. A reason that comes while one runs is another load
 * after it, so the last change always shows, however slow the connection. SvelteKit drops a load
 * when a newer one or a navigation starts, so this never starts either on top of the other.
 */
const EVERY_MS = 3_000;

export type Refresher = {
	/** Something may have changed: load when that is next possible. */
	ask: () => void;
	/** While the person goes to another page nothing loads; what came meanwhile loads after. */
	hold: (navigating: boolean) => void;
};

/**
 * `ready` says whether the server answers: SvelteKit replaces the whole page with an error when a
 * load fails, and a half-written form or an open session would be lost.
 */
export function createRefresher(
	ready: () => Promise<boolean>,
	load: () => Promise<void>
): Refresher {
	let wanted = false;
	let held = false;
	let running = false;
	let last = Number.NEGATIVE_INFINITY;
	let timer: ReturnType<typeof setTimeout> | undefined;

	async function run(): Promise<void> {
		running = true;
		try {
			if (await ready()) {
				// A navigation that began while asking comes first; the reason stays noted.
				if (!held) {
					wanted = false;
					await load();
				}
			}
		} finally {
			running = false;
			last = performance.now();
			plan();
		}
	}

	function plan(): void {
		if (!wanted || held || running || timer !== undefined) {
			return;
		}
		timer = setTimeout(
			() => {
				timer = undefined;
				// A hidden page loads when it is shown again (resumable-stream.ts).
				if (wanted && !held && document.visibilityState !== 'hidden') {
					void run();
				}
			},
			Math.max(0, last + EVERY_MS - performance.now())
		);
	}

	return {
		ask: () => {
			wanted = true;
			plan();
		},
		hold: (navigating) => {
			// The load under way is dropped by the navigation, so it has to come again.
			wanted ||= navigating && running;
			held = navigating;
			plan();
		}
	};
}

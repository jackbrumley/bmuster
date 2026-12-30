import { onMount } from 'svelte';

/**
 * The server's time on a page (SPEC-LIVE LV5): the time its data was loaded, plus how long ago
 * that was. The computer's own clock can be wrong, so it never decides what has expired or how
 * long ago something was, and two people always read the same.
 */
const TICK_MS = 5_000;

export class ServerClock {
	readonly #loaded: { atMs: number; since: number };
	#tick = $state(0);

	/** Made during component set-up; `loadedAtMs` reads the page data, so a reload sets it right. */
	constructor(loadedAtMs: () => number, tickMs = TICK_MS) {
		this.#loaded = $derived({ atMs: loadedAtMs(), since: performance.now() });
		onMount(() => {
			const timer = setInterval(() => {
				this.#tick = performance.now();
			}, tickMs);
			return () => {
				clearInterval(timer);
			};
		});
	}

	get now(): number {
		return this.#loaded.atMs + Math.max(0, this.#tick - this.#loaded.since);
	}
}

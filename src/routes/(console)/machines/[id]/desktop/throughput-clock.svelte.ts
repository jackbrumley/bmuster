/** Frames and bytes over the last second, for the status line. */
export type Throughput = { fps: number; bytesPerSecond: number };

/** Counts what arrives while a session runs, and says once a second how much that was. */
export class ThroughputClock {
	latest = $state<Throughput>({ fps: 0, bytesPerSecond: 0 });
	readonly #tick: () => void;
	#frames = 0;
	#bytes = 0;
	#timer: ReturnType<typeof setInterval> | undefined;

	/** `tick` runs once a second too, after the figures are in. */
	constructor(tick: () => void) {
		this.#tick = tick;
	}

	frame(): void {
		this.#frames += 1;
	}

	received(bytes: number): void {
		this.#bytes += bytes;
	}

	start(): void {
		this.stop();
		this.#timer = setInterval(() => {
			this.latest = { fps: this.#frames, bytesPerSecond: this.#bytes };
			this.#frames = 0;
			this.#bytes = 0;
			this.#tick();
		}, 1000);
	}

	stop(): void {
		clearInterval(this.#timer);
		this.#timer = undefined;
		this.latest = { fps: 0, bytesPerSecond: 0 };
	}
}

import { SvelteMap } from 'svelte/reactivity';
import type { MachineStatusEvent } from '#lib/domain/machines/machine-events.ts';
import type { MachineStatus } from '#lib/domain/machines/machine.ts';
import {
	MACHINE_STATUS_EVENT,
	machineStatusEventSchema
} from '#lib/schemas/machines/machine-events.ts';
import { apiEvents } from '#lib/utils/api-client.ts';
import { resumableStream } from './resumable-stream.ts';

/**
 * Machine status as it changes (SPEC-PRESENCE P5, P9), for the Machines list
 * and the machine pages (through `MachinePresence`). The page keeps its loaded
 * data; a pushed status is laid over it only while it is newer than that
 * data, so a later reload wins. Without the push (no EventSource, or the
 * stream refused) the page is reloaded every 15 seconds instead, while it is
 * visible. A page that was hidden (phones suspend a background tab's stream)
 * or lost the network reloads once and opens the stream again when it is
 * back (P12).
 */

export class LiveStatuses {
	readonly #pushed = new SvelteMap<string, { status: MachineStatus; atMs: number }>();

	/** The server time of the newest event, for "Offline · just now" (0 before any). */
	latestAtMs = $state(0);

	/** The status to show: the pushed one unless the page's data is newer. */
	statusOf(machineId: string, loaded: MachineStatus, loadedAtMs: number): MachineStatus {
		const pushed = this.#pushed.get(machineId);
		return pushed !== undefined && pushed.atMs >= loadedAtMs ? pushed.status : loaded;
	}

	apply(event: MachineStatusEvent): void {
		const atMs = Date.parse(event.atIso);
		this.#pushed.set(event.machineId, { status: event.status, atMs });
		this.latestAtMs = Math.max(this.latestAtMs, atMs);
	}

	/**
	 * Listens to `url` (GET /api/machines/events) until the returned stop is
	 * called (from `onMount`). `refresh` reloads the page's data: after a
	 * dropped stream comes back, on the fallback timer, and when the page is
	 * shown again or the network returns.
	 */
	connect(url: string, refresh: () => void): () => void {
		return resumableStream(
			(handlers) =>
				apiEvents({
					url,
					event: MACHINE_STATUS_EVENT,
					reply: machineStatusEventSchema,
					onEvent: (event) => {
						this.apply(event);
					},
					...handlers
				}),
			refresh
		);
	}
}

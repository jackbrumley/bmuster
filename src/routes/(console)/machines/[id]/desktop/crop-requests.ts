import type { DesktopRegion, ViewerMessage } from '#lib/domain/desktop/messages.ts';
import type { Size } from './input.ts';
import { containsRegion, padRegion } from './viewport-crop.ts';

/** How long the view has to be still before its detail is asked for. */
const SETTLE_MS = 140;

/**
 * Asks the agent for sharp detail of the part of the display on view while
 * zoomed in, once the view settles, keeping the crop already asked for while
 * it still covers the view.
 */
export class CropRequests {
	readonly #send: (message: ViewerMessage) => void;
	#requested: { region: DesktopRegion; zoom: number } | undefined;
	#timer: ReturnType<typeof setTimeout> | undefined;

	constructor(send: (message: ViewerMessage) => void) {
		this.#send = send;
	}

	/** The view moves: whatever waits to be asked for is out of date. */
	hold(): void {
		clearTimeout(this.#timer);
	}

	/** The picture starts again: nothing has been asked for. */
	reset(): void {
		this.hold();
		this.#requested = undefined;
	}

	/** `needed`: the part of `display` on view, or undefined when the whole picture will do. */
	update(
		generation: number,
		needed: DesktopRegion | undefined,
		display: Size | undefined,
		zoom: number
	): void {
		const requested = this.#requested;
		if (
			requested !== undefined &&
			(needed === undefined || !containsRegion(requested.region, needed))
		) {
			this.#requested = undefined;
			this.#send({ type: 'viewport-crop', generation, region: null, zoom: 1 });
		}
		if (
			needed === undefined ||
			display === undefined ||
			(requested?.zoom === zoom && containsRegion(requested.region, needed))
		) {
			return;
		}
		const region = padRegion(needed, display);
		this.#timer = setTimeout(() => {
			this.#requested = { region, zoom };
			this.#send({ type: 'viewport-crop', generation, region, zoom });
		}, SETTLE_MS);
	}
}

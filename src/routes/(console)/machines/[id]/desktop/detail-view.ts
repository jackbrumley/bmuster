import type { DesktopRegion, ViewerMessage } from '#lib/domain/desktop/messages.ts';

/** A pinch goes through many scales, and each may need its own tiles: wait until it stops. */
const ZOOM_SETTLE_MS = 140;
/** While panning the agent hears this often what is on view; it takes ten views a second. */
const PAN_EVERY_MS = 100;

type View = { generation: number; region: DesktopRegion; zoom: number };

function sameView(a: View | undefined, b: View): boolean {
	return (
		a?.generation === b.generation &&
		a.zoom === b.zoom &&
		a.region.x === b.region.x &&
		a.region.y === b.region.y &&
		a.region.width === b.region.width &&
		a.region.height === b.region.height
	);
}

/** Tells the agent what is on view while zoomed in, so it can send sharp tiles (SPEC-SHARP-PICTURE). */
export class DetailView {
	readonly #send: (message: ViewerMessage) => void;
	#sent: View | undefined;
	#sentAt = 0;
	#timer: ReturnType<typeof setTimeout> | undefined;

	constructor(send: (message: ViewerMessage) => void) {
		this.#send = send;
	}

	/** The picture starts again, or the page goes: nothing has been asked for. */
	reset(): void {
		clearTimeout(this.#timer);
		this.#sent = undefined;
	}

	/** `region`: the part of the display on view, or undefined when the whole picture will do. */
	update(generation: number, region: DesktopRegion | undefined, zoom: number): void {
		clearTimeout(this.#timer);
		if (region === undefined) {
			if (this.#sent !== undefined) {
				this.#sent = undefined;
				this.#send({ type: 'detail-view', generation, region: null, zoom: 1 });
			}
			return;
		}
		const view = { generation, region, zoom };
		if (sameView(this.#sent, view)) return;
		const wait =
			this.#sent?.zoom === zoom
				? Math.max(0, this.#sentAt + PAN_EVERY_MS - performance.now())
				: ZOOM_SETTLE_MS;
		this.#timer = setTimeout(() => {
			this.#sent = view;
			this.#sentAt = performance.now();
			this.#send({ type: 'detail-view', ...view });
		}, wait);
	}
}

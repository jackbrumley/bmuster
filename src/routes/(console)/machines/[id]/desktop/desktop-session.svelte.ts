import {
	FLAG_KEYFRAME,
	FLAG_LAST_PART,
	coversFrame,
	parseFrame,
	type FrameHeader,
	type Tile
} from '#lib/domain/desktop/frame.ts';
import {
	DEFAULT_DESKTOP_SETTINGS,
	type AutoLevel,
	type DesktopRegion,
	type DesktopSettings,
	type InputMessage,
	type ViewerMessage
} from '#lib/domain/desktop/messages.ts';
import type { DesktopScreen } from '#lib/domain/desktop/screen.ts';
import { DESKTOP_MODES, type DesktopMode } from '#lib/domain/sessions/session.ts';
import { SessionLink, type Connection, type SessionRoute } from '#lib/runes/session-link.svelte.ts';
import { agentDesktopMessageSchema, type DesktopDisplay } from '#lib/schemas/desktop/desktop.ts';
import { readAutoStart, saveAutoStart, sustainedStart, type AutoStart } from './auto-quality.ts';
import { DesktopClipboard } from './clipboard.svelte.ts';
import type { DesktopCanvas } from './desktop-canvas.ts';
import type { LocalCursor } from './local-cursor.ts';
import type { Handover } from './pop-out.ts';
import { containsRegion, padRegion } from './viewport-crop.ts';
import type { Size } from './input.ts';

/**
 * One desktop session as the page sees it (SPEC-DESKTOP): the shared session
 * link carries the socket and reattaching; this reads the agent's frames
 * and messages, draws, acknowledges, and sends the viewer's input. A
 * watch-only session never sends input at all.
 */

/** Frames and bytes over the last second, for the status line. */
export type Throughput = { fps: number; bytesPerSecond: number };

type Viewport = { width: number; height: number; pixelRatio: number };

function sameViewport(a: Viewport | undefined, b: Viewport): boolean {
	return a?.width === b.width && a.height === b.height && a.pixelRatio === b.pixelRatio;
}

function isMode(text: string): text is DesktopMode {
	return DESKTOP_MODES.some((mode) => mode === text);
}

/** The frame after `seq`, wrapping at 32 bits. */
function nextSeq(seq: number): number {
	return seq === 0xffff_ffff ? 1 : seq + 1;
}

export class DesktopSession {
	mode = $state<DesktopMode | undefined>(undefined);
	displays = $state<DesktopDisplay[]>([]);
	displayRevision = $state(0);
	viewportGeneration = $state<number | undefined>(undefined);
	crop = $state<DesktopRegion | undefined>(undefined);
	/** A display id, or `all` for every display in one picture. */
	current = $state<string | undefined>(undefined);
	/** The agent can show every display at once (SPEC-DESKTOP-ALL-SCREENS). */
	allScreens = $state(false);
	/** What the screen at the machine shows; the agent says so after hello and on every change. */
	screen = $state<DesktopScreen | undefined>(undefined);
	/** The agent paused frames because no acknowledgement came for 10 s (4.3). */
	stalled = $state(false);
	/** The agent's last error, for the person to read. */
	problem = $state<string | undefined>(undefined);
	throughput = $state<Throughput>({ fps: 0, bytesPerSecond: 0 });
	/** The stream's frame size; undefined before the first frame. */
	frameSize = $state<{ width: number; height: number } | undefined>(undefined);
	settings = $state<DesktopSettings>({ ...DEFAULT_DESKTOP_SETTINGS });
	/** The level Auto picked, while quality is on Auto and the agent says (SPEC-DESKTOP 20). */
	autoLevel = $state<AutoLevel | undefined>(undefined);
	/** Copy and paste with the machine (SPEC-DESKTOP 21); the agent answers control sessions only. */
	readonly clipboard = new DesktopClipboard((message) => {
		this.#send(message);
	});

	readonly #link: SessionLink;
	readonly #canvas: DesktopCanvas;
	readonly #cursor: LocalCursor;
	readonly #viewport: () => Viewport;
	readonly #machineId: string;
	/** The viewport the agent last heard in `hello`. */
	#sentViewport: Viewport | undefined;
	/** Where Auto starts: what the last session on this machine sustained. */
	#autoStart: AutoStart;
	#autoSince = 0;
	/** Batches of the frame being received; drawn when its last part comes. */
	#parts: { seq: number; tiles: Tile[] } | undefined;
	#lastDrawn: number | undefined;
	#receivedCrop: DesktopRegion | undefined;
	/** The crop and sequence which the canvas actually drew. */
	#drawnCrop: { region: DesktopRegion; seq: number } | undefined;
	#pictureRecovery: ReturnType<typeof setInterval> | undefined;
	#cropNeedsKeyframe = false;
	#awaitingDisplays = false;
	#hasOverview = $state(false);
	#imageEpoch = 0;
	#connectionEpoch = 0;
	#requestedCrop: { region: DesktopRegion; zoom: number } | undefined;
	#cropTimer: ReturnType<typeof setTimeout> | undefined;
	#drawing: Promise<void> = Promise.resolve();
	#frames = 0;
	#bytes = 0;
	#clock: ReturnType<typeof setInterval> | undefined;
	#approvalTimer: ReturnType<typeof setTimeout> | undefined;

	/** `route`: the console's own endpoints, or a share link's (SPEC-SHARE-LINKS). */
	constructor(
		machineId: string,
		canvas: DesktopCanvas,
		cursor: LocalCursor,
		viewport: () => Viewport,
		route: SessionRoute
	) {
		this.#canvas = canvas;
		this.#cursor = cursor;
		this.#viewport = viewport;
		this.#machineId = machineId;
		this.#autoStart = readAutoStart(machineId);
		this.#link = new SessionLink(route, machineId, {
			attached: () => {
				this.#connectionEpoch += 1;
				this.#resetPicture();
			},
			ready: () => {
				this.#greet();
			},
			binary: (data) => {
				this.#onBinary(data);
			},
			text: (text) => {
				this.#onText(text);
			},
			ended: () => {
				this.#connectionEpoch += 1;
				this.#clearApprovalTimer();
				// The next session is a fresh choice: only a reattach keeps the mode.
				this.#resetPicture();
				this.mode = undefined;
				this.screen = undefined;
				this.clipboard.stop();
				this.#stopClock();
			}
		});
	}

	askApproval(): void {
		if (this.screen?.kind !== 'approval' || this.screen.phase === 'pending') {
			return;
		}
		this.#clearApprovalTimer();
		const requestMessage = 'Requesting approval on the machine…';
		this.screen = { kind: 'approval', phase: 'pending', message: requestMessage };
		this.#send({ type: 'ask-approval' });
		this.#approvalTimer = setTimeout(() => {
			if (this.screen?.kind === 'approval' && this.screen.message === requestMessage) {
				this.screen = {
					kind: 'approval',
					phase: 'declined',
					message: 'The agent did not respond. Refresh agent diagnostics in Manage and try again.'
				};
			}
			this.#approvalTimer = undefined;
		}, 15_000);
	}

	get connection(): Connection {
		return this.#link.connection;
	}

	/** True when this viewer may send input: a control session whose machine end is open. */
	get controlling(): boolean {
		const connection = this.#link.connection;
		return this.mode === 'control' && connection.kind === 'live' && connection.ready;
	}

	/** The running session, for the pop-out window to adopt (SPEC-DESKTOP-POPOUT 6). */
	get handover(): Handover | undefined {
		const saved = this.#link.handover;
		const mode = this.mode;
		return saved === undefined || mode === undefined
			? undefined
			: { sessionId: saved.sessionId, mode, sinceMs: saved.sinceMs };
	}

	/** Takes on a session handed over from the tab; `resume` then joins it. */
	adopt(handover: Handover): void {
		this.#link.adopt({
			sessionId: handover.sessionId,
			sinceMs: handover.sinceMs,
			tag: handover.mode
		});
	}

	/** Comes back to this tab's running session after a reload; false when there is none. */
	async resume(): Promise<boolean> {
		const tag = await this.#link.resume();
		if (tag === undefined) {
			return false;
		}
		this.mode = isMode(tag) ? tag : 'watch';
		this.#startClock();
		return true;
	}

	async start(mode: DesktopMode): Promise<void> {
		this.#clearApprovalTimer();
		this.problem = undefined;
		this.stalled = false;
		this.screen = undefined;
		if (await this.#link.start({ kind: 'desktop', mode }, mode)) {
			this.mode = mode;
			this.#startClock();
		}
	}

	/**
	 * Watch only to control and back. A ticket carries its permissions, so a
	 * new mode is a new session: this one ends, and one in the new mode opens.
	 */
	async switchMode(mode: DesktopMode): Promise<void> {
		if (mode === this.mode) {
			return;
		}
		this.end();
		await this.start(mode);
	}

	/** Input from the viewer; dropped unless this session controls (SPEC-DESKTOP 7). */
	input(message: InputMessage): void {
		if (this.controlling) {
			this.#send(message);
		}
	}

	/** Asks for a whole new frame (after a gap, or to resume after a stall). */
	requestKeyframe(): void {
		this.stalled = false;
		this.#send({ type: 'keyframe' });
	}

	selectDisplay(id: string): void {
		if (id === this.current) {
			return;
		}
		this.input({ type: 'release-all' });
		this.#send({ type: 'select-display', display: id });
	}

	changeSettings(settings: DesktopSettings): void {
		if (settings.quality !== 'auto') {
			this.autoLevel = undefined;
		}
		this.settings = settings;
		this.#sendSettings();
	}

	/**
	 * The viewer's screen may have changed size (full screen, rotation, the
	 * window resized): when it did, the agent hears the new size so a Fit
	 * picture is made for it. The same size again sends nothing.
	 */
	viewportChanged(): void {
		if (
			this.#link.connection.kind === 'live' &&
			this.#link.connection.ready &&
			!sameViewport(this.#sentViewport, this.#viewport())
		) {
			this.#greet();
		}
	}

	/** Requests detail after the view settles, keeping the current crop while it covers the view. */
	updateCrop(visible: DesktopRegion | undefined, display: Size | undefined, zoom: number): void {
		clearTimeout(this.#cropTimer);
		const generation = this.viewportGeneration;
		const connection = this.connection;
		if (generation === undefined || connection.kind !== 'live' || !connection.ready) {
			return;
		}
		const requested = this.#requestedCrop;
		const needed = this.settings.scale === 'fit' && this.#hasOverview ? visible : undefined;
		if (
			requested !== undefined &&
			(needed === undefined || !containsRegion(requested.region, needed))
		) {
			this.#requestedCrop = undefined;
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
		this.#cropTimer = setTimeout(() => {
			this.#requestedCrop = { region, zoom };
			this.#send({ type: 'viewport-crop', generation, region, zoom });
		}, 140);
	}

	#repairPicture(): void {
		this.#drawnCrop = undefined;
		if (this.#pictureRecovery === undefined) {
			this.requestKeyframe();
			// The agent rate-limits keyframe requests. Retry even if the screen is idle.
			this.#pictureRecovery = setInterval(() => {
				if (this.connection.kind === 'live' && this.connection.ready) this.requestKeyframe();
			}, 1000);
		}
	}

	#finishPictureRepair(): void {
		clearInterval(this.#pictureRecovery);
		this.#pictureRecovery = undefined;
	}

	#resetCrop(): void {
		clearTimeout(this.#cropTimer);
		this.#finishPictureRepair();
		this.#drawnCrop = undefined;
		this.#requestedCrop = undefined;
		this.#receivedCrop = undefined;
		this.#cropNeedsKeyframe = false;
		this.#hasOverview = false;
		this.crop = undefined;
		this.#imageEpoch += 1;
	}

	#resetPicture(): void {
		this.#resetCrop();
		this.#parts = undefined;
		this.#lastDrawn = undefined;
		this.#drawing = Promise.resolve();
		this.#canvas.clearOverview();
		this.frameSize = undefined;
	}

	/** Ends the session on the machine. */
	end(): void {
		this.input({ type: 'release-all' });
		this.#link.end();
	}

	async takeBack(): Promise<void> {
		await this.#link.takeBack();
	}

	/** The page is going away: keys up, let go of the socket, not the session. */
	detach(): void {
		this.input({ type: 'release-all' });
		this.#stopClock();
		this.#clearApprovalTimer();
		this.#connectionEpoch += 1;
		this.#resetCrop();
		this.clipboard.stop();
		this.#link.detach();
	}

	#send(message: ViewerMessage): void {
		this.#link.sendText(JSON.stringify(message));
	}

	/** `hello` on every (re)attach, then the settings; the agent answers with a keyframe. */
	#greet(): void {
		this.#resetCrop();
		this.viewportGeneration = undefined;
		this.#awaitingDisplays = true;
		this.#parts = undefined;
		this.#lastDrawn = undefined;
		this.#cursor.forget();
		const viewport = this.#viewport();
		this.#sentViewport = viewport;
		this.#send({ type: 'hello', codecs: ['jpeg'], viewport, viewportCrop: true });
		this.#sendSettings();
		this.#send({ type: 'keyframe' });
		if (this.mode === 'control') {
			this.clipboard.started();
		}
	}

	#sendSettings(): void {
		this.#send({ type: 'settings', ...this.settings, autoStart: this.#autoStart });
	}

	/** Once Auto has held a level long enough, the next session here starts from it. */
	#rememberAutoLevel(): void {
		if (this.settings.quality !== 'auto' || this.autoLevel === undefined) {
			return;
		}
		const start = sustainedStart(this.autoLevel, this.#autoSince, Date.now());
		if (start !== undefined && start !== this.#autoStart) {
			this.#autoStart = start;
			saveAutoStart(this.#machineId, start);
		}
	}

	#startClock(): void {
		this.#stopClock();
		this.#clock = setInterval(() => {
			this.throughput = { fps: this.#frames, bytesPerSecond: this.#bytes };
			this.#frames = 0;
			this.#bytes = 0;
			this.#rememberAutoLevel();
		}, 1000);
	}

	#stopClock(): void {
		clearInterval(this.#clock);
		this.#clock = undefined;
		this.throughput = { fps: 0, bytesPerSecond: 0 };
	}

	#clearApprovalTimer(): void {
		clearTimeout(this.#approvalTimer);
		this.#approvalTimer = undefined;
	}

	#onText(text: string): void {
		this.#bytes += text.length;
		let json: unknown;
		try {
			json = JSON.parse(text);
		} catch {
			return;
		}
		const parsed = agentDesktopMessageSchema.safeParse(json);
		if (!parsed.success) {
			return;
		}
		const message = parsed.data;
		switch (message.type) {
			case 'displays': {
				const changed =
					message.current !== this.current ||
					JSON.stringify(message.list) !== JSON.stringify(this.displays);
				if (
					changed ||
					(!this.#awaitingDisplays &&
						this.viewportGeneration !== undefined &&
						message.viewportGeneration !== this.viewportGeneration)
				) {
					if (this.viewportGeneration !== undefined) {
						this.#canvas.clearOverview();
						this.frameSize = undefined;
					}
					this.#resetCrop();
					this.#parts = undefined;
					this.displayRevision += 1;
				}
				this.#awaitingDisplays = false;
				this.viewportGeneration = message.viewportGeneration;
				this.displays = message.list;
				this.current = message.current;
				this.allScreens = message.allScreens;
				return;
			}
			case 'stream':
				if (this.viewportGeneration !== undefined && message.display === this.current) {
					this.#receivedCrop = message.crop;
					this.#cropNeedsKeyframe = true;
					this.#parts = undefined;
				}
				return;
			case 'state':
				this.#clearApprovalTimer();
				this.screen = message.screen;
				return;
			case 'stalled':
				this.stalled = true;
				return;
			case 'auto-quality':
				if (this.settings.quality === 'auto' && message.level !== this.autoLevel) {
					this.autoLevel = message.level;
					this.#autoSince = Date.now();
				}
				return;
			case 'clipboard':
				this.clipboard.received(message.text);
				return;
			case 'clipboard-sent':
				this.clipboard.sent();
				return;
			case 'clipboard-changed':
				void this.clipboard.changed(message.text);
				return;
			case 'clipboard-synced':
				this.clipboard.synced();
				return;
			case 'error':
				if (message.code === 'clipboard-failed') {
					this.clipboard.failed(message.message);
					return;
				}
				// A device sync that did not land stays quiet (SPEC-DESKTOP 21.11).
				if (message.code === 'clipboard-sync-failed') {
					this.clipboard.syncFailed();
					return;
				}
				this.#clearApprovalTimer();
				if (this.screen?.kind === 'approval' && this.screen.phase === 'pending') {
					this.screen = { kind: 'approval', phase: 'declined', message: message.message };
				}
				this.problem = message.message;
				return;
		}
	}

	#onBinary(data: Uint8Array): void {
		this.#bytes += data.byteLength;
		const parsed = parseFrame(data);
		if (parsed.kind === 'bad') {
			if (parsed.wrongVersion) {
				this.problem = parsed.message;
				this.#send({ type: 'disconnect' });
			}
			return;
		}
		const frame = parsed.frame;
		switch (frame.kind) {
			case 'h264':
				// Phase 2; this console offers JPEG only, so none should come.
				return;
			case 'cursor-shape':
				void this.#cursor.shape(frame.id, frame.hotspotX, frame.hotspotY, frame.png);
				return;
			case 'cursor-position':
				this.#cursor.position(frame.id, frame.x, frame.y, frame.visible);
				return;
			case 'tiles':
				this.#onTiles(frame.header, frame.tiles);
				return;
		}
	}

	#onTiles(header: FrameHeader, tiles: Tile[]): void {
		const { seq, flags } = header;
		if (this.#parts !== undefined && this.#parts.seq !== seq) {
			// The rest of the last frame never came: start again from a whole one.
			this.#parts = undefined;
			this.requestKeyframe();
		}
		const parts = this.#parts ?? { seq, tiles: [] };
		parts.tiles.push(...tiles);
		this.#parts = parts;
		if ((flags & FLAG_LAST_PART) === 0) {
			return;
		}
		this.#parts = undefined;
		const keyframe = (flags & FLAG_KEYFRAME) !== 0;
		if (!keyframe && this.#lastDrawn !== undefined && seq !== nextSeq(this.#lastDrawn)) {
			this.requestKeyframe();
		}
		if (this.#cropNeedsKeyframe && !keyframe && this.#receivedCrop === undefined) {
			this.requestKeyframe();
			this.#send({ type: 'ack', seq });
			return;
		}
		this.#cropNeedsKeyframe = false;
		const crop = this.#receivedCrop;
		const negotiated = this.viewportGeneration !== undefined;
		const epoch = this.#imageEpoch;
		const connection = this.#connectionEpoch;
		const current = () => epoch === this.#imageEpoch;
		this.#lastDrawn = seq;
		this.stalled = false;
		this.#drawing = this.#drawing
			.then(() => {
				if (!current()) return false;
				if (negotiated) {
					const previous = this.#drawnCrop;
					const valid = keyframe
						? coversFrame(header, parts.tiles)
						: crop === undefined
							? this.#hasOverview
							: previous?.region === crop && nextSeq(previous.seq) === seq;
					if (!valid) {
						if (crop === undefined) this.#hasOverview = false;
						this.#repairPicture();
						return false;
					}
				}
				return this.#canvas.draw(header, parts.tiles, crop !== undefined, current);
			})
			.then(
				(drawn) => {
					if (!drawn || !current()) return;
					this.#frames += 1;
					this.#drawnCrop = crop === undefined ? undefined : { region: crop, seq };
					this.#finishPictureRepair();
					this.crop = crop;
					if (crop === undefined) {
						this.frameSize = { width: header.width, height: header.height };
						this.#hasOverview = true;
					}
				},
				() => {
					// A tile that would not decode: draw everything again.
					if (!current()) return;
					if (negotiated) {
						if (crop === undefined) this.#hasOverview = false;
						this.#repairPicture();
					} else {
						this.requestKeyframe();
					}
				}
			)
			.then(() => {
				if (connection === this.#connectionEpoch) this.#send({ type: 'ack', seq });
			});
	}
}

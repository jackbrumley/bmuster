import {
	FLAG_KEYFRAME,
	FLAG_LAST_PART,
	coversFrame,
	parseFrame,
	type DetailTile,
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
import { DetailView } from './detail-view.ts';
import { rememberedPick, type DisplayMemory } from './display-memory.ts';
import type { LocalCursor } from './local-cursor.ts';
import type { Handover } from './pop-out.ts';
import type { Size } from './input.ts';
import { ThroughputClock, type Throughput } from './throughput-clock.svelte.ts';
import type { Zoom } from './zoom.ts';

/**
 * One desktop session as the page sees it (SPEC-DESKTOP): the shared session
 * link carries the socket and reattaching; this reads the agent's frames
 * and messages, draws, acknowledges, and sends the viewer's input. A
 * watch-only session never sends input at all.
 */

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
	/** Counts the sharp tiles' changes, so the stage draws them again. */
	detailRevision = $state(0);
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
	#pictureRecovery: ReturnType<typeof setInterval> | undefined;
	#needsKeyframe = false;
	#awaitingDisplays = false;
	#hasOverview = $state(false);
	#imageEpoch = 0;
	#connectionEpoch = 0;
	readonly #view = new DetailView((message) => {
		this.#send(message);
	});
	readonly #memory: DisplayMemory;
	/** A new session has yet to show a display: the first ones listed decide which. */
	#opening = false;
	#drawing: Promise<void> = Promise.resolve();
	readonly #clock = new ThroughputClock(() => {
		this.#rememberAutoLevel();
	});
	#approvalTimer: ReturnType<typeof setTimeout> | undefined;

	/**
	 * `route`: the console's own endpoints, or a share link's (SPEC-SHARE-LINKS).
	 * `memory`: the display last picked here; a share link's guest has none.
	 */
	constructor(
		machineId: string,
		canvas: DesktopCanvas,
		cursor: LocalCursor,
		viewport: () => Viewport,
		route: SessionRoute,
		memory: DisplayMemory
	) {
		this.#canvas = canvas;
		this.#cursor = cursor;
		this.#viewport = viewport;
		this.#machineId = machineId;
		this.#memory = memory;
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
				this.#clock.stop();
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

	get throughput(): Throughput {
		return this.#clock.latest;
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
		this.#opening = false;
		const tag = await this.#link.resume();
		if (tag === undefined) {
			return false;
		}
		this.mode = isMode(tag) ? tag : 'watch';
		this.#clock.start();
		return true;
	}

	async start(mode: DesktopMode): Promise<void> {
		this.#clearApprovalTimer();
		this.problem = undefined;
		this.stalled = false;
		this.screen = undefined;
		this.#opening = true;
		this.#cursor.startOver();
		if (await this.#link.start({ kind: 'desktop', mode }, mode)) {
			this.mode = mode;
			this.#clock.start();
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

	/** The person picked a display: this browser's next session here opens on it. */
	selectDisplay(id: string): void {
		this.#memory.save(id);
		if (id !== this.current) {
			this.#showDisplay(id);
		}
	}

	#showDisplay(id: string): void {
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

	/** Tells the agent what is on view while zoomed in (`visible`), so it can send sharp tiles of it. */
	lookAt(visible: DesktopRegion | undefined, zoom: number): void {
		const generation = this.viewportGeneration;
		const connection = this.connection;
		if (generation === undefined || connection.kind !== 'live' || !connection.ready) {
			return;
		}
		const region = this.settings.scale === 'fit' && this.#hasOverview ? visible : undefined;
		if (region === undefined) this.#canvas.clearDetail();
		this.#view.update(generation, region, zoom);
	}

	drawDetail(stage: Size, picture: Size, zoom: Zoom): void {
		this.#canvas.drawDetail(stage, picture, zoom);
	}

	#repairPicture(): void {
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

	#resetDetail(): void {
		this.#view.reset();
		this.#finishPictureRepair();
		this.#needsKeyframe = false;
		this.#hasOverview = false;
		this.#canvas.clearDetail();
		this.#imageEpoch += 1;
	}

	#resetPicture(): void {
		this.#resetDetail();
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
		this.#opening = false;
		await this.#link.takeBack();
	}

	/** The page is going away: keys up, let go of the socket, not the session. */
	detach(): void {
		this.input({ type: 'release-all' });
		this.#clock.stop();
		this.#clearApprovalTimer();
		this.#connectionEpoch += 1;
		this.#resetDetail();
		this.clipboard.stop();
		this.#link.detach();
	}

	#send(message: ViewerMessage): void {
		this.#link.sendText(JSON.stringify(message));
	}

	/** `hello` on every (re)attach, then the settings; the agent answers with a keyframe. */
	#greet(): void {
		this.#resetDetail();
		this.viewportGeneration = undefined;
		this.#awaitingDisplays = true;
		this.#parts = undefined;
		this.#lastDrawn = undefined;
		this.#cursor.forget();
		const viewport = this.#viewport();
		this.#sentViewport = viewport;
		this.#send({ type: 'hello', codecs: ['jpeg'], viewport, detailTiles: true });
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

	#clearApprovalTimer(): void {
		clearTimeout(this.#approvalTimer);
		this.#approvalTimer = undefined;
	}

	#onText(text: string): void {
		this.#clock.received(text.length);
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
					this.#resetDetail();
					this.#parts = undefined;
					this.displayRevision += 1;
				}
				if (
					this.displays.length > 0 &&
					!message.list.some(({ id }) => this.displays.some((known) => known.id === id))
				) {
					this.#cursor.otherScreen();
				}
				this.#awaitingDisplays = false;
				this.viewportGeneration = message.viewportGeneration;
				this.displays = message.list;
				this.current = message.current;
				this.allScreens = message.allScreens;
				// While the machine opens its screen the list can be empty: it decides nothing.
				if (this.#opening && message.list.length > 0) {
					this.#opening = false;
					const pick = rememberedPick(this.#memory.read(), message);
					if (pick !== undefined) {
						this.#showDisplay(pick);
					}
				}
				return;
			}
			case 'stream':
				if (this.viewportGeneration !== undefined && message.display === this.current) {
					this.#needsKeyframe = true;
					this.#parts = undefined;
				}
				return;
			case 'detail-grid':
				if (message.generation === this.viewportGeneration) {
					this.#canvas.startGrid(message.grid, message);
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
		}
	}

	#onBinary(data: Uint8Array): void {
		this.#clock.received(data.byteLength);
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
			case 'detail':
				this.#onDetail(frame.header.seq, frame.grid, frame.header, frame.tiles);
		}
	}

	/** A part of the sharp tiles: kept, drawn and acknowledged as soon as it is here. */
	#onDetail(seq: number, grid: number, size: Size, tiles: DetailTile[]): void {
		const connection = this.#connectionEpoch;
		const epoch = this.#imageEpoch;
		this.#lastDrawn = seq;
		this.stalled = false;
		this.#drawing = this.#drawing
			.then(async () => {
				if (epoch !== this.#imageEpoch) return;
				const part = this.#canvas.checkDetail(grid, size, tiles);
				if (part === 'late') return;
				if (part === 'bad') {
					this.requestKeyframe();
					return;
				}
				await this.#canvas.keepDetail(grid, tiles);
				this.#clock.frame();
				this.detailRevision += 1;
			})
			.catch(() => {
				// A tile that would not decode: the agent starts the tiles again.
				if (epoch === this.#imageEpoch) this.requestKeyframe();
			})
			.then(() => {
				if (connection === this.#connectionEpoch) this.#send({ type: 'ack', seq });
			});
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
		if (this.#needsKeyframe && !keyframe) {
			this.requestKeyframe();
			this.#send({ type: 'ack', seq });
			return;
		}
		this.#needsKeyframe = false;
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
					const valid = keyframe ? coversFrame(header, parts.tiles) : this.#hasOverview;
					if (!valid) {
						this.#hasOverview = false;
						this.#repairPicture();
						return false;
					}
				}
				return this.#canvas.draw(header, parts.tiles, current);
			})
			.then(
				(drawn) => {
					if (!drawn || !current()) return;
					this.#clock.frame();
					this.#finishPictureRepair();
					this.frameSize = { width: header.width, height: header.height };
					this.#hasOverview = true;
				},
				() => {
					// A tile that would not decode: draw everything again.
					if (!current()) return;
					if (negotiated) {
						this.#hasOverview = false;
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

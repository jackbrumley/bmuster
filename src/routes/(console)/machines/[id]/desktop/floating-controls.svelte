<script lang="ts">
	import type {
		AutoLevel,
		DesktopSettings as PictureSettings,
		InputMessage
	} from '#lib/domain/desktop/messages.ts';
	import type { OsFamily } from '#lib/domain/machines/machine.ts';
	import type { DesktopMode } from '#lib/domain/sessions/session.ts';
	import ChipGroup from '#lib/ui/chip-group.svelte';
	import Panel from '#lib/ui/panel.svelte';
	import TabBar from '#lib/ui/tab-bar.svelte';
	import { CONTROLS_SHORTCUT } from './controls-shortcut.ts';
	import ZoomControls from './zoom-controls.svelte';
	import type { ZoomControls as ViewerZoom } from './zoom.ts';
	import DesktopSettings from './desktop-settings.svelte';
	import FloatingButton from './floating-button.svelte';
	import { BUTTON_SIZE, cornerOf, type FloatingPosition } from './floating-position.ts';
	import ClipboardPanel from './clipboard-panel.svelte';
	import type { SheetFiles, SheetTransfers } from './desktop-files.svelte.ts';
	import FloatingSessionTab from './floating-session-tab.svelte';
	import type { DesktopClipboard } from './clipboard.svelte.ts';
	import KeyBar from './key-bar.svelte';
	import KeysMenu from './keys-menu.svelte';
	import type { Attention, ChromeAction, SessionStatus } from './session-actions.ts';
	import {
		clearOf,
		NO_COVER,
		scrollEdges,
		sheetEdge,
		sheetLayout,
		sheetTabs,
		type Room,
		type SheetCover,
		type SheetTab as Tab
	} from './sheet-layout.ts';
	import type { TouchMode } from './touch-gestures.ts';

	/**
	 * The collapsed floating controls (SPEC-DESKTOP-FLOATING, option A and
	 * FB5–FB8): one round button over the screen that can be dragged
	 * anywhere; let go, it snaps to the nearest edge. Where the bar is
	 * offered (`expand`), a tap expands it; on phones and narrow windows a
	 * tap opens the sheet: a bottom sheet on an upright screen, a full-height
	 * side panel on a screen on its side, with tabs for the keys, the
	 * picture, the screen picker and the session, each scrolling inside the
	 * sheet with a fade where there is more. The sheet touches the edges of
	 * the screen, and the screen beside it stays live (SPEC-PHONE-SESSIONS
	 * part D): nothing lies over it, a touch there drives the machine, and
	 * only the button (an X, kept clear of the sheet) or Escape closes the
	 * sheet. `oncover` hears what the sheet covers. The screen's input takes
	 * only events aimed at the screen itself (`screen-input.ts`), and a drag
	 * swallows its pointer's events on the way down, so neither the button
	 * nor the sheet ever clicks on the machine. The tabs come from the
	 * session's actions (SPEC-DESKTOP 23): each action has a home tab here.
	 */
	let {
		fab = $bindable(),
		position = $bindable(),
		onmoved,
		oncover,
		expand,
		actions,
		status,
		attention,
		transfers,
		osFamily,
		mode,
		canSwitch,
		touchMode,
		zoom,
		displays,
		display,
		settings,
		autoLevel,
		agentVersion,
		send,
		clipboard,
		backToScreen,
		ontouchmode,
		ondisplay,
		onsettings,
		onswitch,
		exit,
		onexit,
		ondisconnect,
		files
	}: {
		/** The round button, for the owner to focus after collapsing the bar. */
		fab: HTMLButtonElement | undefined;
		/** Where the button sits; its owner remembers it. */
		position: FloatingPosition;
		/** A drag put the button somewhere new. */
		onmoved: () => void;
		/** What the sheet covers of the stage now; nothing while it is closed. */
		oncover: (cover: SheetCover) => void;
		/** Expands the bar instead of opening the sheet (wide screens); `keyboard` when a key pressed the button. */
		expand: ((keyboard: boolean) => void) | undefined;
		/** What the session offers now (`session-actions.ts`). */
		actions: readonly ChromeAction[];
		/** The session's status in a few words, for the Session tab. */
		status: SessionStatus;
		/** Something waiting (files, a clipboard notice), for the badge on the button. */
		attention: Attention | undefined;
		/** The Transfers panel, in the Session tab; undefined without files. */
		transfers: SheetTransfers | undefined;
		osFamily: OsFamily;
		/** Undefined while no session runs: then only Leave full screen shows. */
		mode: DesktopMode | undefined;
		/** The person may control, so they may change mode. */
		canSwitch: boolean;
		touchMode: TouchMode;
		zoom: ViewerZoom;
		/** The machine's displays; the Screen tab shows when there is more than one. */
		displays: readonly { value: string; label: string; count: undefined }[];
		display: string | null;
		settings: PictureSettings;
		/** The level Auto picked, when it is on and the agent says. */
		autoLevel: AutoLevel | undefined;
		agentVersion: string;
		send: (message: InputMessage) => void;
		/** Copy and paste with the machine: the Clipboard tab, in a control session. */
		clipboard: DesktopClipboard;
		/** Gives the keyboard back to the screen after an action. */
		backToScreen: () => void;
		ontouchmode: (mode: TouchMode) => void;
		ondisplay: (id: string) => void;
		onsettings: (settings: PictureSettings) => void;
		onswitch: (mode: DesktopMode) => void;
		/** What the exit action leaves: full screen, or the pop-out window (SPEC-DESKTOP-POPOUT 9). */
		exit: 'full-screen' | 'window';
		onexit: () => void;
		ondisconnect: () => void;
		/** Upload files and Download N files in the Session tab, Get copied files in the Clipboard tab (SPEC-SESSION-FILES). */
		files: SheetFiles | undefined;
	} = $props();

	const uid = $props.id();
	const control = $derived(mode === 'control');

	/** Page pixels between the sheet and the button beside it. */
	const BUTTON_GAP = 8;

	let open = $state(false);
	/** The tab the person picked; until then, or once it goes away, the opening tab. */
	let chosen = $state<Tab>();
	/** The phone's keyboard is open: the sheet folds to the key bar, at the top. */
	let typing = $state(false);
	let area = $state<HTMLElement>();
	let areaWidth = $state(0);
	let areaHeight = $state(0);
	let sheet = $state<HTMLElement>();
	/** The room beside the open sheet for the button; undefined while it is closed. */
	let room = $state.raw<Room>();
	let scroller = $state<HTMLElement>();
	/** More of the tab to see above or below: the fades show. */
	let edges = $state({ above: false, below: false });

	const tabs = $derived(sheetTabs(actions));
	/** A control session opens on its keys, or on what waits (files: Session; a clipboard notice: Clipboard); any other on Session. */
	const shown = $derived<Tab>(
		chosen !== undefined && tabs.some((tab) => tab.value === chosen)
			? chosen
			: !control || attention?.kind === 'files'
				? 'session'
				: attention?.kind === 'clipboard'
					? 'clipboard'
					: 'keys'
	);
	const layout = $derived(
		sheetLayout({ width: areaWidth, height: areaHeight }, position, BUTTON_SIZE)
	);
	const edge = $derived(sheetEdge(layout, typing));
	/** While the sheet is open: as near the button's own place as the sheet allows. */
	const place = $derived(
		room === undefined
			? undefined
			: clearOf(
					cornerOf(position, { width: areaWidth, height: areaHeight }, BUTTON_SIZE),
					room,
					BUTTON_SIZE
				)
	);

	function close(): void {
		open = false;
		typing = false;
	}

	function pick(tab: Tab): void {
		chosen = tab;
		scroller?.scrollTo({ top: 0 });
	}

	/** Runs an action that ends the sheet's use (switch mode, leave full screen, disconnect). */
	function leave(action: () => void): () => void {
		return () => {
			close();
			action();
		};
	}

	function measure(): void {
		if (scroller instanceof HTMLElement) {
			edges = scrollEdges(scroller);
		}
	}

	/** Escape closes the open sheet, wherever the focus is, and leaves it on the button. */
	function onWindowKey(event: KeyboardEvent): void {
		if (open && event.key === 'Escape') {
			close();
			fab?.focus();
		}
	}

	// What the open sheet covers, and the room it leaves the button, as either changes size.
	$effect(() => {
		const box = sheet;
		const around = area;
		const against = edge;
		// bind:this sets null, not undefined, when the sheet closes.
		if (!(box instanceof HTMLElement) || !(around instanceof HTMLElement)) {
			return;
		}
		const look = () => {
			const covers = box.getBoundingClientRect();
			const within = around.getBoundingClientRect();
			const left = against === 'left' ? covers.right - within.left + BUTTON_GAP : 0;
			const top = against === 'top' ? covers.bottom - within.top + BUTTON_GAP : 0;
			room = {
				left,
				top,
				right: against === 'right' ? covers.left - within.left - BUTTON_GAP : within.width,
				bottom: against === 'bottom' ? covers.top - within.top - BUTTON_GAP : within.height
			};
			const size = against === 'left' || against === 'right' ? covers.width : covers.height;
			oncover({ kind: 'sheet', edge: against, size });
		};
		const observer = new ResizeObserver(look);
		observer.observe(box);
		observer.observe(around);
		look();
		return () => {
			observer.disconnect();
			room = undefined;
			oncover(NO_COVER);
		};
	});

	// The fades follow the tab's content as it changes (More, another tab) and the sheet's size.
	$effect(() => {
		const box = scroller;
		// bind:this sets null, not undefined, when the sheet closes.
		if (!(box instanceof HTMLElement)) {
			return;
		}
		const observer = new ResizeObserver(measure);
		observer.observe(box);
		for (const child of box.children) {
			observer.observe(child);
		}
		measure();
		return () => {
			observer.disconnect();
		};
	});

	function onTap(keyboard: boolean): void {
		if (expand !== undefined) {
			expand(keyboard);
		} else if (open) {
			close();
		} else {
			open = true;
		}
	}
</script>

<svelte:window onkeydown={onWindowKey} />

<div class="layer">
	<div class="area" bind:this={area} bind:clientWidth={areaWidth} bind:clientHeight={areaHeight}>
		<FloatingButton
			bind:element={fab}
			bind:position
			{area}
			{place}
			{attention}
			expanded={open}
			controls={expand === undefined ? `${uid}-sheet` : undefined}
			shortcut={expand === undefined ? undefined : CONTROLS_SHORTCUT}
			ondragstart={close}
			{onmoved}
			ontap={onTap}
		/>
	</div>
	{#if open}
		<div
			id="{uid}-sheet"
			class="sheet edge-{edge}"
			bind:this={sheet}
			role="group"
			aria-label="Session options"
		>
			<Panel heading={undefined} actions={undefined} tone="docked-{edge}" padding="none">
				<div class="inner">
					{#if !typing}
						<div class="tabs">
							<TabBar
								label="Session options"
								{tabs}
								panel="{uid}-tab"
								bind:value={() => shown, pick}
							/>
						</div>
					{/if}
					<div class="scroller">
						<div
							class="scroll"
							id="{uid}-tab"
							role="tabpanel"
							aria-label={tabs.find((tab) => tab.value === shown)?.label}
							bind:this={scroller}
							onscroll={measure}
						>
							<div class="content">
								{#if shown === 'keys' && control}
									<KeyBar
										{osFamily}
										{send}
										onkeyboard={(keyboardOpen: boolean) => (typing = keyboardOpen)}
										onpaste={(text: string) => {
											clipboard.pasteFromKeyboard(text);
										}}
									/>
									{#if !typing}
										<KeysMenu {osFamily} {send} afterSend={backToScreen} footnote={undefined} />
									{/if}
								{:else if shown === 'clipboard' && control}
									<ClipboardPanel {clipboard} getCopied={files?.getCopied} />
								{:else if shown === 'picture' && mode !== undefined}
									<ZoomControls controls={zoom} />
									<DesktopSettings {settings} {autoLevel} {agentVersion} onchange={onsettings} />
								{:else if shown === 'screen'}
									<ChipGroup
										label="Screen"
										options={displays}
										bind:value={
											() => display,
											(value: string | null) => {
												if (value !== null) {
													close();
													ondisplay(value);
												}
											}
										}
									/>
								{:else if shown === 'session'}
									<FloatingSessionTab
										{status}
										{transfers}
										{mode}
										{canSwitch}
										{touchMode}
										{exit}
										{ontouchmode}
										onswitch={(next: DesktopMode) => {
											close();
											onswitch(next);
										}}
										onexit={leave(onexit)}
										ondisconnect={leave(ondisconnect)}
										files={files === undefined
											? undefined
											: {
													upload: leave(files.upload),
													download:
														files.download === undefined
															? undefined
															: { label: files.download.label, run: leave(files.download.run) },
													getCopied: files.getCopied
												}}
									/>
								{/if}
							</div>
						</div>
						{#if edges.above}
							<div class="fade top" aria-hidden="true"></div>
						{/if}
						{#if edges.below}
							<div class="fade bottom" aria-hidden="true"></div>
						{/if}
					</div>
				</div>
			</Panel>
		</div>
	{/if}
</div>

<style>
	.layer {
		position: absolute;
		inset: 0;
		z-index: 2;
		pointer-events: none;
	}

	/* Where the button may sit: the screen less the safe-area insets and a small gap. */
	.area {
		position: absolute;
		z-index: 1;
		top: calc(var(--space-3) + var(--safe-top));
		right: calc(var(--space-3) + var(--safe-right));
		bottom: calc(var(--space-3) + var(--safe-bottom));
		left: calc(var(--space-3) + var(--safe-left));
		pointer-events: none;
	}

	/* Against the edges of the screen: its content, not the sheet, keeps clear of the safe areas. */
	.sheet {
		position: absolute;
		right: 0;
		left: 0;
		display: flex;
		flex-direction: column;
		max-height: 45%;
		pointer-events: auto;
	}

	/* An upright screen: across the bottom. */
	.sheet.edge-bottom {
		bottom: 0;
	}

	/* Above the phone's keyboard, which rises from the bottom. */
	.sheet.edge-top {
		top: 0;
	}

	/* A screen on its side: a full-height panel on the button's side. */
	.sheet.edge-left,
	.sheet.edge-right {
		top: 0;
		bottom: 0;
		display: grid;
		grid-template-rows: minmax(0, 1fr);
		max-height: none;
	}

	.sheet.edge-left {
		right: auto;
		width: min(calc(380px + var(--safe-left)), 50%);
	}

	.sheet.edge-right {
		left: auto;
		width: min(calc(380px + var(--safe-right)), 50%);
	}

	.inner {
		display: grid;
		grid-template-rows: auto minmax(0, 1fr);
		min-height: 0;
		padding: var(--safe-top) var(--safe-right) var(--safe-bottom) var(--safe-left);
	}

	/* The side away from the screen's edge has no safe area to clear. */
	.edge-bottom .inner {
		padding-top: 0;
	}

	.edge-top .inner {
		grid-template-rows: minmax(0, 1fr);
		padding-bottom: 0;
	}

	.edge-left .inner {
		padding-right: 0;
	}

	.edge-right .inner {
		padding-left: 0;
	}

	.tabs {
		padding: var(--space-3) var(--space-3) 0;
	}

	.scroller {
		position: relative;
		display: grid;
		grid-template-rows: minmax(0, 1fr);
		min-height: 0;
	}

	.scroll {
		min-height: 0;
		overflow-y: auto;
		overscroll-behavior: contain;
	}

	.content {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		align-content: start;
		gap: var(--space-3);
		padding: var(--space-3);
	}

	/* There is more this way: the content fades out under the edge. */
	.fade {
		position: absolute;
		right: 0;
		left: 0;
		height: var(--space-8);
		pointer-events: none;
	}

	.fade.top {
		top: 0;
		background: linear-gradient(var(--surface-elevated), transparent);
	}

	.fade.bottom {
		bottom: 0;
		background: linear-gradient(transparent, var(--surface-elevated));
	}
</style>

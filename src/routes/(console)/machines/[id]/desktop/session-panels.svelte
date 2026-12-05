<script lang="ts">
	import type {
		DesktopSettings as PictureSettings,
		InputMessage
	} from '#lib/domain/desktop/messages.ts';
	import ChipGroup from '#lib/ui/chip-group.svelte';
	import Panel from '#lib/ui/panel.svelte';
	import ZoomControls from './zoom-controls.svelte';
	import ClipboardPanel from './clipboard-panel.svelte';
	import { CONTROLS_SHORTCUT } from './controls-shortcut.ts';
	import DesktopSettings from './desktop-settings.svelte';
	import KeyBar from './key-bar.svelte';
	import KeysMenu from './keys-menu.svelte';
	import type { SessionChrome } from './session-chrome.svelte.ts';
	import type { TouchMode } from './touch-gestures.ts';
	import TouchInputChoice from './touch-input-choice.svelte';
	import TransfersPanel from './transfers-panel.svelte';

	/**
	 * What the bar's tools open, under the tab's bar and under the floating
	 * bar alike (SPEC-DESKTOP 23): picture settings, the Keys menu or the
	 * clipboard (one at a time), and the Transfers panel. On a touch screen
	 * the floating bar's Keys panel also holds the phone keys with the
	 * keyboard toggle and the touch input choice (SPEC-DESKTOP-FLOATING FB8),
	 * which the page shows under the screen instead.
	 */
	let {
		chrome,
		touch,
		floating
	}: {
		chrome: SessionChrome;
		touch: boolean;
		/** Under the floating bar: the Keys panel tells of the shortcut that collapses it (FB14). */
		floating: boolean;
	} = $props();

	let panels = $state<HTMLElement>();
	const pickerOpen = $derived(chrome.panel === 'display' || chrome.panel === 'zoom');

	function dismissOutside(event: PointerEvent): void {
		const target = event.target;
		if (
			panels instanceof HTMLElement &&
			target instanceof Node &&
			!panels.contains(target) &&
			!chrome.isPanelTrigger(target)
		) {
			chrome.dismissPanels();
		}
	}

	function dismissWithEscape(event: KeyboardEvent): void {
		if (pickerOpen && event.key === 'Escape' && !event.defaultPrevented) {
			event.preventDefault();
			event.stopPropagation();
			chrome.dismissPanel(true);
		}
	}

	function focusPicker(element: HTMLElement): void {
		(
			element.querySelector<HTMLButtonElement>('button[aria-pressed="true"]') ??
			element.querySelector<HTMLButtonElement>('button:not(:disabled)')
		)?.focus();
	}

	function send(message: InputMessage): void {
		chrome.send(message);
	}
</script>

<svelte:window onpointerdown={dismissOutside} onkeydowncapture={dismissWithEscape} />

{#if chrome.panel !== 'none' || chrome.transfersOpen}
	<div class="panels" bind:this={panels}>
		{#if pickerOpen}
			<div class="picker" use:focusPicker>
				<Panel heading={undefined} actions={undefined} tone="normal" padding="normal">
					{#if chrome.panel === 'display'}
						<ChipGroup
							label="Display"
							options={chrome.displays}
							bind:value={
								() => chrome.display,
								(value: string | null) => {
									if (value !== null) chrome.selectDisplay(value);
								}
							}
						/>
					{:else}
						<ZoomControls controls={chrome.zoom} />
					{/if}
				</Panel>
			</div>
		{:else if chrome.panel === 'settings' && chrome.session !== undefined}
			<DesktopSettings
				settings={chrome.session.settings}
				autoLevel={chrome.session.autoLevel}
				agentVersion={chrome.machine.agentVersion}
				onchange={(next: PictureSettings) => {
					chrome.changeSettings(next);
				}}
			/>
		{:else if chrome.panel === 'clipboard' && chrome.session !== undefined}
			<ClipboardPanel clipboard={chrome.session.clipboard} getCopied={chrome.getCopied} />
		{:else if chrome.panel === 'keys'}
			{#if touch && chrome.session !== undefined}
				{@const clipboard = chrome.session.clipboard}
				<div class="touch">
					<KeyBar
						osFamily={chrome.machine.osFamily}
						{send}
						onkeyboard={undefined}
						onpaste={(text: string) => {
							clipboard.pasteFromKeyboard(text);
						}}
					/>
					<TouchInputChoice
						value={chrome.touchMode}
						onchange={(next: TouchMode) => {
							chrome.chooseTouchMode(next);
						}}
					/>
				</div>
			{/if}
			<KeysMenu
				osFamily={chrome.machine.osFamily}
				{send}
				afterSend={() => {
					chrome.focusScreen();
				}}
				footnote={floating
					? `${CONTROLS_SHORTCUT} collapses and expands these controls; it is never sent to the machine.`
					: undefined}
			/>
		{/if}
		{#if chrome.transfersOpen && chrome.files !== undefined}
			<TransfersPanel sender={chrome.files.sender} />
		{/if}
	</div>
{/if}

<style>
	.panels {
		display: grid;
		gap: var(--space-2);
		min-width: 0;
	}

	.picker {
		justify-self: start;
		max-width: 100%;
	}

	.touch {
		display: grid;
		gap: var(--space-2);
		padding: var(--space-2);
		border-radius: var(--radius-inner);
		background: var(--surface-elevated);
	}
</style>

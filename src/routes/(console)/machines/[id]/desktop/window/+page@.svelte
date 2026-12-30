<script lang="ts">
	import { onMount } from 'svelte';
	import { refreshPage } from '#lib/runes/page-refresh.ts';
	import { resolve } from '$app/paths';
	import { connectLive } from '#lib/runes/live-events.ts';
	import { tellOfUse } from '#lib/runes/use-of-page.ts';
	import { MachinePresence, provideMachinePresence } from '#lib/runes/machine-presence.svelte.ts';
	import MachineUnreachable from '../../machine-unreachable.svelte';
	import { asksFirst, hasPermission } from '#lib/domain/access/access.ts';
	import type { DesktopMode } from '#lib/domain/sessions/session.ts';
	import { signedInUserOf } from '#lib/domain/machines/machine.ts';
	import WindowFrame from '#lib/shell/window-frame.svelte';
	import { consoleSessionRoute } from '#lib/runes/session-link.svelte.ts';
	import DesktopStart from '../desktop-start.svelte';
	import DesktopView from '../desktop-view.svelte';
	import type { PageProps } from './$types';

	/**
	 * The machine's screen in a window of its own (SPEC-DESKTOP-POPOUT 9–12):
	 * the tab's Pop out opens it with the running session in its address,
	 * and it joins that session the way a reload does, so the session moves
	 * here rather than doubling. The picture fills the window with the same
	 * controls as full screen (SPEC-DESKTOP 23): the floating bar with a
	 * mouse, the controls button on touch. No console around it.
	 */
	let { data }: PageProps = $props();

	const machine = $derived(data.machine);
	// The same live status as every machine page (SPEC-PRESENCE P10): this window has no layout above it.
	const presence = new MachinePresence(() => ({
		machineId: data.machine.id,
		status: data.machine.status,
		loadedAtMs: data.now
	}));
	provideMachinePresence(presence);
	onMount(() => presence.connect(resolve('/api/machines/events'), refreshPage));
	// Nor the console's frame: what this person may do here follows changes too (SPEC-LIVE LV2).
	onMount(() => connectLive(resolve('/api/live'), refreshPage));
	onMount(tellOfUse);
	const status = $derived(presence.status);
	const canControl = $derived(hasPermission(data.grants, 'desktop-control'));
</script>

<svelte:head>
	<title>{machine.name}</title>
</svelte:head>

<WindowFrame>
	{#if status.kind !== 'online'}
		<MachineUnreachable {status} detail="The desktop opens when it is back." />
	{:else}
		<DesktopView
			{machine}
			route={consoleSessionRoute('desktop', machine.id)}
			{canControl}
			files={{ kind: 'machine', canFiles: hasPermission(data.grants, 'files') }}
			frame={{ kind: 'window' }}
		>
			{#snippet start(begin: (mode: DesktopMode) => void)}
				<DesktopStart
					user={signedInUserOf(machine)}
					{canControl}
					asksFirst={asksFirst(data.grants, canControl ? 'desktop-control' : 'desktop-view')}
					onstart={begin}
				/>
			{/snippet}
		</DesktopView>
	{/if}
</WindowFrame>

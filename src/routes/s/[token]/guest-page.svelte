<script lang="ts">
	import { ServerClock } from '#lib/runes/server-clock.svelte.ts';
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { IconClock, IconLinkOff } from '@tabler/icons-svelte-runes';
	import {
		sharePermissionsLabel,
		timeLeftLabel,
		type GuestView
	} from '#lib/domain/share-links/share-links.ts';
	import { guestStatusReplySchema } from '#lib/schemas/share-links/share-links.ts';
	import PublicPage from '#lib/shell/public-page.svelte';
	import EmptyState from '#lib/ui/empty-state.svelte';
	import { apiRequest } from '#lib/utils/api-client.ts';
	import GuestDesktop from './guest-desktop.svelte';

	/**
	 * The guest page (SPEC-SHARE-LINKS SL18): no console, just the shared
	 * machine's screen, who shared it, when it ends and a countdown. The page
	 * asks the server every 10 seconds whether the link still works and the machine can be reached, so an
	 * ended link (End now, its creator losing access) shows at once as ended.
	 */
	let {
		token,
		guest,
		connected,
		loadedAtMs
	}: { token: string; guest: GuestView; connected: boolean; loadedAtMs: number } = $props();

	const clock = new ServerClock(() => loadedAtMs, 1000);
	const now = $derived(clock.now);
	/** What the server last said of the machine, after the page was loaded. */
	let checked = $state<boolean | undefined>(undefined);
	let endedByServer = $state(false);

	const expiresMs = $derived(Date.parse(guest.expiresIso));
	const ended = $derived(endedByServer || now >= expiresMs);
	const endsAt = $derived(
		new Date(expiresMs).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
	);

	async function checkStatus(): Promise<void> {
		const result = await apiRequest({
			method: 'GET',
			url: resolve('/s/[token]/status', { token }),
			body: undefined,
			reply: guestStatusReplySchema
		});
		if (!result.ok && result.status === 404) {
			endedByServer = true;
		}
		if (result.ok) {
			checked = result.data.connected;
		}
	}

	onMount(() => {
		const poll = setInterval(() => {
			if (!ended) {
				void checkStatus();
			}
		}, 10_000);
		return () => {
			clearInterval(poll);
		};
	});
</script>

<PublicPage width="wide">
	{#if ended}
		<EmptyState
			icon={IconLinkOff}
			title="This link has ended"
			detail="Ask the person who sent it for a new one if you still need access."
			children={undefined}
		/>
	{:else}
		<div class="guest">
			<header class="head">
				<h1>{guest.machineName}</h1>
				<p class="banner" role="note">
					Shared by {guest.sharedByName} · ends {endsAt}
				</p>
				<p class="facts">
					For {guest.recipient} · {sharePermissionsLabel(guest.permissions)}
				</p>
				<p class="countdown" role="timer" aria-live="off">
					<IconClock size={16} /> Ends in {timeLeftLabel(expiresMs, now)}
				</p>
			</header>
			<GuestDesktop
				{token}
				machineName={guest.machineName}
				osFamily={guest.osFamily}
				agentVersion={guest.agentVersion}
				connected={checked ?? connected}
				canControl={guest.permissions.includes('desktop-control')}
			/>
			<p class="note">
				The person at this computer sees that you are connected, with the name you give, and can
				disconnect you. Your name, address and browser are recorded.
			</p>
		</div>
	{/if}
</PublicPage>

<style>
	.guest {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-4);
	}

	.head {
		display: grid;
		gap: var(--space-1);
	}

	h1 {
		font-size: var(--text-2xl);
		font-weight: var(--weight-bold);
		overflow-wrap: anywhere;
	}

	.banner {
		color: var(--brand);
		font-weight: var(--weight-semibold);
	}

	.facts,
	.note {
		color: var(--muted);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}

	.countdown {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		color: var(--text-soft);
		font-size: var(--text-sm);
		font-variant-numeric: tabular-nums;
	}
</style>

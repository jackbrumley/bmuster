<script lang="ts">
	import { onMount } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import {
		TRUSTED_PROXIES_ANCHOR,
		type UnknownProxy
	} from '#lib/domain/settings/trusted-proxies.ts';
	import Button from '#lib/ui/button.svelte';
	import Notice from '#lib/ui/notice.svelte';

	/**
	 * Tells an admin that their request came through a proxy nobody has trusted (SPEC-PROXY rule 4),
	 * so everyone behind it looks like one person. Only a link: trusting it is decided in Settings → Security.
	 * This browser remembers a dismissal for that proxy address; another address is asked about anew.
	 */
	let { unknown }: { unknown: UnknownProxy | null } = $props();

	const dismissedKey = (proxy: string): string => `bmuster.proxy-notice.dismissed.${proxy}`;

	// What this browser remembers is known only there, so nothing shows until the page is up.
	let mounted = $state(false);
	const dismissedNow = new SvelteSet<string>();

	onMount(() => {
		mounted = true;
	});

	/** Storage can be blocked (private windows); then a dismissal lasts until the page is reloaded. */
	function remembered(proxy: string): boolean {
		try {
			return localStorage.getItem(dismissedKey(proxy)) !== null;
		} catch {
			return false;
		}
	}

	function dismiss(proxy: string): void {
		dismissedNow.add(proxy);
		try {
			localStorage.setItem(dismissedKey(proxy), 'yes');
		} catch {
			// `dismissedNow` keeps it hidden until then.
		}
	}

	const shown = $derived(
		mounted &&
			unknown !== null &&
			page.route.id !== '/(console)/settings/security' &&
			!dismissedNow.has(unknown.proxy) &&
			!remembered(unknown.proxy)
			? unknown
			: null
	);
</script>

{#if shown !== null}
	<Notice tone="warning" title="BMuster is behind a proxy it does not trust">
		<p>
			You came through <strong>{shown.proxy}</strong>. Everyone who comes that way is recorded with
			that address, and they share one sign-in limit. If you trust it, BMuster records you as
			<strong>{shown.client}</strong>.
		</p>
		<div class="actions">
			<a href="{resolve('/(console)/settings/security')}#{TRUSTED_PROXIES_ANCHOR}"
				>Review in Settings</a
			>
			<Button
				variant="secondary"
				size="compact"
				type="button"
				onclick={() => {
					dismiss(shown.proxy);
				}}
			>
				Dismiss
			</Button>
		</div>
	</Notice>
{/if}

<style>
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-4);
	}

	a {
		display: inline-flex;
		align-items: center;
		min-height: 40px;
		text-decoration: underline;
	}
</style>

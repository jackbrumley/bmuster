<script lang="ts">
	import { resolve } from '$app/paths';
	import { linkProviderReplySchema } from '#lib/schemas/auth/providers.ts';
	import Button from '#lib/ui/button.svelte';
	import Panel from '#lib/ui/panel.svelte';
	import { showToast } from '#lib/ui/toast.svelte.ts';
	import { apiRequest } from '#lib/utils/api-client.ts';
	import { leaveFor } from './leave-for.ts';

	/**
	 * Link a sign-in provider to this account (SPEC-PHONE-SESSIONS part G). The person signs in
	 * at the provider and comes back here; the API client asks who is there when the sign-in is not recent.
	 */
	let { providers }: { providers: { id: string; name: string }[] } = $props();

	let busy = $state(false);

	async function link(provider: { id: string; name: string }): Promise<void> {
		busy = true;
		const result = await apiRequest({
			method: 'POST',
			url: resolve('/api/account/providers/[id=uuid]/link', { id: provider.id }),
			body: { recheck: { kind: 'none' } },
			reply: linkProviderReplySchema
		});
		busy = false;
		if (!result.ok) {
			showToast(result.message, 'error');
			return;
		}
		leaveFor(result.data.authorizationUrl);
	}
</script>

<Panel heading="Link a sign-in provider" actions={undefined} tone="normal" padding="normal">
	<p class="text">
		Sign in with one of these as well. You sign in there once now, then use Continue with on the
		sign-in page.
	</p>
	<div class="actions">
		{#each providers as provider (provider.id)}
			<Button
				variant="secondary"
				size="compact"
				type="button"
				onclick={busy ? undefined : () => void link(provider)}
			>
				<span class="label">Link {provider.name}</span>
			</Button>
		{/each}
	</div>
</Panel>

<style>
	.text {
		color: var(--text-soft);
		font-size: var(--text-sm);
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}

	/* A long provider name is cut, so the button never leaves a phone's screen. */
	.label {
		max-width: min(240px, 60vw);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>

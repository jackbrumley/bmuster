<script lang="ts">
	import { refreshAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { IconTrash } from '@tabler/icons-svelte-runes';
	import {
		TRUSTED_PROXIES_LABEL,
		type TrustedProxiesView
	} from '#lib/domain/settings/trusted-proxies.ts';
	import {
		addedProxySchema,
		trustedProxiesReplySchema
	} from '#lib/schemas/settings/trusted-proxies.ts';
	import Button from '#lib/ui/button.svelte';
	import { confirmAction } from '#lib/ui/confirm-action.svelte.ts';
	import Notice from '#lib/ui/notice.svelte';
	import Panel from '#lib/ui/panel.svelte';
	import TextField from '#lib/ui/text-field.svelte';
	import { showToast } from '#lib/ui/toast.svelte.ts';
	import { apiRequest, type ApiResult } from '#lib/utils/api-client.ts';

	/**
	 * Trusted proxies (SPEC-PROXY rule 6): the address recorded for this admin now, the proxies
	 * whose word is taken for who is asking, and the one their own request suggests. Nothing is
	 * trusted until they say so, and the server asks who they are each time.
	 */
	let { proxies }: { proxies: TrustedProxiesView } = $props();

	const you = $derived(proxies.you);

	let draft = $state('');
	let error = $state<string | undefined>(undefined);
	let busy = $state(false);

	async function send(
		method: 'POST' | 'DELETE',
		proxy: string,
		done: string
	): Promise<ApiResult<{ proxies: string[] }>> {
		busy = true;
		const result = await apiRequest({
			method,
			url: resolve('/api/settings/trusted-proxies'),
			body: { proxy },
			reply: trustedProxiesReplySchema
		});
		if (result.ok) {
			showToast(done, 'success');
			await refreshAll();
		}
		busy = false;
		return result;
	}

	async function trust(proxy: string): Promise<void> {
		const result = await send('POST', proxy, `${proxy} is trusted.`);
		if (!result.ok) {
			showToast(result.message, 'error');
		}
	}

	async function add(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (busy) {
			return;
		}
		const checked = addedProxySchema(proxies.trusted).safeParse(draft);
		if (!checked.success) {
			error = checked.error.issues.map((issue) => issue.message).join(' ');
			return;
		}
		const result = await send('POST', checked.data, `${checked.data} is trusted.`);
		error = result.ok ? undefined : result.message;
		if (result.ok) {
			draft = '';
		}
	}

	async function remove(proxy: string): Promise<void> {
		const yes = await confirmAction({
			title: `Stop trusting ${proxy}?`,
			message:
				'Everyone who comes through it is then recorded with the proxy’s own address, and they share one sign-in limit.',
			confirmLabel: 'Stop trusting it'
		});
		if (!yes) {
			return;
		}
		const result = await send('DELETE', proxy, `${proxy} is no longer trusted.`);
		if (!result.ok) {
			showToast(result.message, 'error');
		}
	}
</script>

<Panel heading={TRUSTED_PROXIES_LABEL} actions={undefined} tone="normal" padding="normal">
	<p class="text">
		Behind a reverse proxy (Nginx Proxy Manager, Traefik, Caddy), everyone seems to come from the
		proxy. Trust yours, and BMuster records each visitor’s own address and gives each their own
		sign-in limit.
	</p>

	<p class="you">
		<span class="text">Your address, as BMuster records it now</span>
		<code>{you.address}</code>
	</p>

	{#if you.claim.kind === 'claimed'}
		<Notice
			tone="info"
			title={you.claim.by === 'connection'
				? 'You came through a proxy BMuster does not trust'
				: 'Not your address? It may be another proxy'}
		>
			<p>
				{you.address} says it passes on requests for others. If you trust it, BMuster records you as
				<strong>{you.claim.address}</strong>. Trust it only if it is your own proxy.
			</p>
			<div>
				<Button
					variant="primary"
					size="compact"
					type="button"
					onclick={busy ? undefined : () => void trust(you.address)}
				>
					Trust this proxy
				</Button>
			</div>
		</Notice>
	{/if}

	{#if proxies.trusted.length === 0}
		<p class="text">No proxies are trusted.</p>
	{:else}
		<ul aria-label={TRUSTED_PROXIES_LABEL}>
			{#each proxies.trusted as proxy (proxy)}
				<li>
					<code>{proxy}</code>
					<button
						type="button"
						class="remove"
						data-raw-button="icon"
						aria-label="Remove {proxy}"
						disabled={busy}
						onclick={() => void remove(proxy)}
					>
						<IconTrash size={18} />
					</button>
				</li>
			{/each}
		</ul>
	{/if}

	<form onsubmit={add}>
		<TextField
			label="Address or range to trust"
			name="proxy"
			type="text"
			autocomplete="off"
			autocapitalize="off"
			required={false}
			{error}
			bind:value={draft}
		/>
		<p class="hint">
			For a proxy in Docker, trust its network, such as 172.18.0.0/16, because a container’s address
			can change. Keep a range small: anyone who connects from a trusted address can choose the
			address recorded for them.
		</p>
		<div class="actions">
			<Button variant="secondary" size="compact" type="submit" onclick={undefined}>Add</Button>
		</div>
	</form>
</Panel>

<style>
	.text {
		color: var(--text-soft);
		font-size: var(--text-sm);
	}

	.hint {
		color: var(--muted);
		font-size: var(--text-xs);
	}

	code {
		min-width: 0;
		font-family: var(--font-mono);
		overflow-wrap: anywhere;
	}

	.you {
		display: grid;
		gap: var(--space-1);
	}

	.you code {
		font-size: var(--text-lg);
		font-weight: var(--weight-semibold);
	}

	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-3);
		min-height: 48px;
		border-top: 1px solid var(--border);
	}

	li:last-child {
		border-bottom: 1px solid var(--border);
	}

	.remove {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 40px;
		height: 40px;
		border: none;
		border-radius: var(--radius-pill);
		background: none;
		color: var(--muted);
		cursor: pointer;
	}

	.remove:hover {
		background: var(--surface-muted);
	}

	form {
		display: grid;
		gap: var(--space-2);
	}

	.actions {
		display: flex;
		justify-content: flex-end;
	}
</style>

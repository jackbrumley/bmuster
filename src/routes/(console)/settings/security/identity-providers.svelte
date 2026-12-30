<script lang="ts">
	import { IconBrandWindows, IconPlus, IconShieldLock } from '@tabler/icons-svelte-runes';
	import { newPeopleLabel, type IdentityProviderView } from '#lib/domain/auth/identity-provider.ts';
	import Button from '#lib/ui/button.svelte';
	import ListCard from '#lib/ui/list-card.svelte';
	import ListRow from '#lib/ui/list-row.svelte';
	import { newProviderDraft, providerDraftOf } from './provider-draft.ts';
	import ProviderModal from './provider-modal.svelte';

	/** Sign-in providers (SPEC-SIGN-IN S9). The client secret is write-only. */
	let {
		providers,
		onlyWayIn
	}: {
		providers: IdentityProviderView[];
		/** Who could no longer sign in without each provider, by its id. */
		onlyWayIn: Record<string, string[]>;
	} = $props();

	let shown = $state<{ kind: 'closed' } | { kind: 'add' } | { kind: 'edit'; id: string }>({
		kind: 'closed'
	});
	let draft = $state(newProviderDraft());

	const editingId = $derived(shown.kind === 'edit' ? shown.id : undefined);
	const editing = $derived(providers.find((provider) => provider.id === editingId));

	function openAdd(): void {
		draft = newProviderDraft();
		shown = { kind: 'add' };
	}

	function openEdit(provider: IdentityProviderView): void {
		draft = providerDraftOf(provider);
		shown = { kind: 'edit', id: provider.id };
	}
</script>

{#snippet addProvider()}
	<Button variant="secondary" size="compact" type="button" onclick={openAdd}>
		<IconPlus size={18} /> Add provider
	</Button>
{/snippet}

{#snippet providerRow(provider: IdentityProviderView)}
	<ListRow
		action={{
			kind: 'button',
			onclick: () => {
				openEdit(provider);
			}
		}}
		align="center"
		dimmed={false}
	>
		<span class="icon">
			{#if provider.kind === 'microsoft-entra'}
				<IconBrandWindows size={20} />
			{:else}
				<IconShieldLock size={20} />
			{/if}
		</span>
		<span class="body">
			<span class="name">{provider.name}</span>
			<span class="meta">{newPeopleLabel(provider.newPeople)}</span>
		</span>
		<span class="state" class:on={provider.enabled}>{provider.enabled ? 'On' : 'Off'}</span>
	</ListRow>
{/snippet}

<ListCard
	heading="Identity providers"
	actions={addProvider}
	label="Identity providers"
	items={providers}
	key={(provider: IdentityProviderView) => provider.id}
	row={providerRow}
	empty="No providers yet. People sign in with a password."
/>

<ProviderModal
	open={shown.kind !== 'closed'}
	{editing}
	onlyWayInFor={editing === undefined ? [] : (onlyWayIn[editing.id] ?? [])}
	bind:draft
	onadded={openEdit}
	onclose={() => {
		shown = { kind: 'closed' };
	}}
/>

<style>
	.icon {
		display: inline-flex;
		color: var(--text-soft);
	}

	.body {
		display: grid;
		flex: 1;
		min-width: 0;
	}

	.name {
		font-weight: var(--weight-semibold);
	}

	.meta {
		color: var(--muted);
		font-size: var(--text-xs);
	}

	.state {
		padding: var(--space-0-5) var(--space-3);
		border-radius: var(--radius-pill);
		background: var(--surface-muted);
		color: var(--muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-semibold);
	}

	.state.on {
		background: var(--success-bg);
		color: var(--success);
	}
</style>

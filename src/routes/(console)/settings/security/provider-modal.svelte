<script lang="ts">
	import { refreshAll } from '$app/navigation';
	import { page } from '$app/state';
	import {
		newPeopleLabel,
		providerMoved,
		providerPreset,
		SECRET_NEEDED_AGAIN,
		type IdentityProviderView,
		type NewPeopleMode,
		type ProviderKind
	} from '#lib/domain/auth/identity-provider.ts';
	import { deletedReplySchema, providerReplySchema } from '#lib/schemas/auth/identity-providers.ts';
	import Button from '#lib/ui/button.svelte';
	import { confirmAction } from '#lib/ui/confirm-action.svelte.ts';
	import CopyField from '#lib/ui/copy-field.svelte';
	import Modal from '#lib/ui/modal.svelte';
	import SegmentedControl from '#lib/ui/segmented-control.svelte';
	import TextField from '#lib/ui/text-field.svelte';
	import { showToast } from '#lib/ui/toast.svelte.ts';
	import { apiRequest } from '#lib/utils/api-client.ts';
	import { providerFieldsOf, type ProviderDraft } from './provider-draft.ts';

	/** Adds, changes or deletes one sign-in provider (SPEC-SIGN-IN S9). */
	let {
		open,
		editing,
		onlyWayInFor,
		draft = $bindable(),
		onadded,
		onclose
	}: {
		open: boolean;
		/** The saved provider being changed; undefined while adding one. */
		editing: IdentityProviderView | undefined;
		/** Who could no longer sign in without it, by name. */
		onlyWayInFor: readonly string[];
		draft: ProviderDraft;
		/** A new one is saved: only now is there a redirect URI to register. */
		onadded: (provider: IdentityProviderView) => void;
		onclose: () => void;
	} = $props();

	let problem = $state<string | undefined>(undefined);
	let secretError = $state<string | undefined>(undefined);
	let busy = $state(false);

	const preset = $derived(providerPreset(draft.kind));
	/** Names who is left with no way in when the provider goes; empty when nobody is. */
	const lockedOut = $derived(
		onlyWayInFor.length === 0
			? ''
			: `It is the only way in for ${onlyWayInFor.join(', ')}. Give them a password on the Users page first.`
	);

	const kinds: { value: ProviderKind; label: string }[] = [
		{ value: 'microsoft-entra', label: providerPreset('microsoft-entra').label },
		{ value: 'authentik', label: providerPreset('authentik').label },
		{ value: 'generic-oidc', label: 'Other' }
	];
	const modes: { value: NewPeopleMode; label: string }[] = [
		{ value: 'invited', label: 'Invited only' },
		{ value: 'auto-create', label: 'Anyone it accepts' }
	];
	const onOff: { value: 'on' | 'off'; label: string }[] = [
		{ value: 'on', label: 'On' },
		{ value: 'off', label: 'Off' }
	];

	function callbackUrl(id: string): string {
		return `${page.url.origin}/auth/oidc/${id}/callback`;
	}

	function chooseKind(kind: ProviderKind): void {
		draft.kind = kind;
		draft.name = providerPreset(kind).name;
	}

	function close(): void {
		problem = undefined;
		secretError = undefined;
		onclose();
	}

	async function save(): Promise<void> {
		secretError =
			editing !== undefined &&
			draft.clientSecret === '' &&
			providerMoved(editing, { issuer: draft.issuer.trim(), clientId: draft.clientId.trim() })
				? SECRET_NEEDED_AGAIN
				: undefined;
		if (secretError !== undefined) {
			return;
		}
		if (editing?.enabled === true && draft.enabled === 'off' && lockedOut !== '') {
			const yes = await confirmAction({
				title: `Turn off ${editing.name}?`,
				message: lockedOut,
				confirmLabel: 'Turn off'
			});
			if (!yes) {
				return;
			}
		}
		busy = true;
		const { clientSecret } = draft;
		const adding = editing === undefined;
		const result = adding
			? await apiRequest({
					method: 'POST',
					url: '/api/identity-providers',
					body: { ...providerFieldsOf(draft), clientSecret },
					reply: providerReplySchema
				})
			: await apiRequest({
					method: 'PATCH',
					url: `/api/identity-providers/${editing.id}`,
					body: {
						...providerFieldsOf(draft),
						clientSecret:
							clientSecret === '' ? { kind: 'keep' } : { kind: 'replace', value: clientSecret }
					},
					reply: providerReplySchema
				});
		busy = false;
		if (!result.ok) {
			problem = result.message;
			return;
		}
		problem = undefined;
		draft.clientSecret = '';
		const saved = result.data.provider;
		if (!adding) {
			showToast(`${saved.name} is saved.`, 'success');
			close();
			await refreshAll();
			return;
		}
		showToast(`${saved.name} is saved. Register its redirect URI with the provider.`, 'success');
		await refreshAll();
		onadded(saved);
	}

	async function remove(provider: IdentityProviderView): Promise<void> {
		const yes = await confirmAction({
			title: `Delete ${provider.name}?`,
			message: `People can no longer sign in with it. Their accounts stay. ${lockedOut}`.trim(),
			confirmLabel: 'Delete'
		});
		if (!yes) {
			return;
		}
		const result = await apiRequest({
			method: 'DELETE',
			url: `/api/identity-providers/${provider.id}`,
			body: undefined,
			reply: deletedReplySchema
		});
		if (!result.ok) {
			showToast(result.message, 'error');
			return;
		}
		showToast(`${provider.name} is deleted.`, 'success');
		close();
		await refreshAll();
	}
</script>

<Modal
	{open}
	title={editing === undefined ? 'Add a sign-in provider' : `Edit ${editing.name}`}
	onclose={close}
>
	{#if editing === undefined}
		<SegmentedControl label="Kind" options={kinds} bind:value={() => draft.kind, chooseKind} />
		<p class="hint">
			After saving, this page shows the redirect URI to register with the provider.
		</p>
	{:else}
		<div class="callback">
			<span class="label">Redirect URI to register with the provider</span>
			<CopyField value={callbackUrl(editing.id)} label="redirect URI" />
		</div>
	{/if}
	<TextField
		label="Name on the sign-in button"
		name="name"
		type="text"
		autocomplete="off"
		autocapitalize="words"
		required={true}
		error={undefined}
		bind:value={draft.name}
	/>
	<TextField
		label="Issuer URL"
		name="issuer"
		type="url"
		autocomplete="off"
		autocapitalize="off"
		required={true}
		error={undefined}
		bind:value={draft.issuer}
	/>
	<p class="hint">{preset.issuerPlaceholder}<br />{preset.issuerHelp}</p>
	<TextField
		label="Client id"
		name="clientId"
		type="text"
		autocomplete="off"
		autocapitalize="off"
		required={true}
		error={undefined}
		bind:value={draft.clientId}
	/>
	<TextField
		label={editing?.hasClientSecret === true
			? 'Client secret (leave empty to keep the saved one)'
			: 'Client secret'}
		name="clientSecret"
		type="password"
		autocomplete="off"
		autocapitalize="off"
		required={editing === undefined}
		error={secretError}
		bind:value={draft.clientSecret}
	/>
	<p class="hint">
		Saving checks the issuer URL, but not the secret. Sign in with the provider once to check that.
	</p>
	<TextField
		label="Scopes"
		name="scopes"
		type="text"
		autocomplete="off"
		autocapitalize="off"
		required={true}
		error={undefined}
		bind:value={draft.scopes}
	/>
	<SegmentedControl label="New people" options={modes} bind:value={draft.newPeople} />
	<p class="hint">{newPeopleLabel(draft.newPeople)}.</p>
	<SegmentedControl label="Sign-in button" options={onOff} bind:value={draft.enabled} />
	{#if problem !== undefined}<p class="problem" role="alert">{problem}</p>{/if}
	{#snippet footer()}
		{#if editing !== undefined}
			{@const provider = editing}
			<span class="spacer">
				<Button variant="danger" size="compact" type="button" onclick={() => void remove(provider)}>
					Delete
				</Button>
			</span>
		{/if}
		<Button variant="secondary" size="compact" type="button" onclick={close}>Cancel</Button>
		<Button variant="primary" size="compact" type="button" onclick={() => void save()}>
			{busy ? 'Saving…' : 'Save'}
		</Button>
	{/snippet}
</Modal>

<style>
	.callback {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-1);
	}

	.label {
		color: var(--text-soft);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
	}

	.hint {
		color: var(--muted);
		font-size: var(--text-xs);
	}

	.problem {
		color: var(--danger);
		font-size: var(--text-sm);
	}

	.spacer {
		margin-right: auto;
	}
</style>

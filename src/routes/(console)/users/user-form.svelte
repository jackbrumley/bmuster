<script lang="ts">
	import SegmentedControl from '#lib/ui/segmented-control.svelte';
	import TextField from '#lib/ui/text-field.svelte';
	import type { ConsoleRole } from '#lib/domain/users/user.ts';

	/**
	 * The fields of the add and edit forms. `email` is read-only for someone a
	 * provider signs in (the provider keeps it). How they sign in is
	 * chosen in sign-in-choice.svelte for someone new, sign-in-change.svelte
	 * for a member, and own-password.svelte for oneself.
	 */
	let {
		name = $bindable(),
		email = $bindable(),
		role = $bindable(),
		emailEditable
	}: {
		name: string;
		email: string;
		role: ConsoleRole;
		emailEditable: { kind: 'yes' } | { kind: 'no'; providerNames: string[] };
	} = $props();

	const roles: { value: ConsoleRole; label: string }[] = [
		{ value: 'member', label: 'Member' },
		{ value: 'admin', label: 'Admin' }
	];
</script>

<TextField
	label="Name"
	name="name"
	type="text"
	autocomplete="off"
	autocapitalize="words"
	required={true}
	error={undefined}
	bind:value={name}
/>
{#if emailEditable.kind === 'yes'}
	<TextField
		label="Email"
		name="email"
		type="email"
		autocomplete="off"
		autocapitalize="off"
		required={true}
		error={undefined}
		bind:value={email}
	/>
{:else}
	<div class="fixed">
		<span class="label">Email</span>
		<p>{email}</p>
		<p class="hint">Kept by {emailEditable.providerNames.join(', ')}; change it there.</p>
	</div>
{/if}
<SegmentedControl label="Role" options={roles} bind:value={role} />

<style>
	.fixed {
		display: grid;
		gap: var(--space-1);
		font-size: var(--text-sm);
	}

	.label {
		color: var(--text-soft);
		font-weight: var(--weight-medium);
	}

	.hint {
		color: var(--muted);
		font-size: var(--text-xs);
	}
</style>

<script lang="ts">
	import SegmentedControl from '#lib/ui/segmented-control.svelte';
	import TextField from '#lib/ui/text-field.svelte';
	import { MIN_PASSWORD_LENGTH } from '#lib/schemas/auth/sign-in.ts';
	import type { SignInChange } from './user-requests.ts';

	/**
	 * How a member signs in, in the Edit form (SPEC-ADMIN-SAFETY part 12): leave it, give them a
	 * password or a link to choose one, or take the password away for a provider only. The server
	 * refuses what would leave them no way in.
	 */
	let {
		change = $bindable(),
		password = $bindable(),
		hasPassword,
		emailReady,
		providerTwoFactor
	}: {
		change: SignInChange;
		password: string;
		hasPassword: boolean;
		emailReady: boolean;
		/** Whether BMuster also asks for a code after a provider, so two-factor stays. */
		providerTwoFactor: boolean;
	} = $props();

	const options = $derived<{ value: SignInChange; label: string }[]>(
		hasPassword
			? [
					{ value: 'keep', label: 'No change' },
					{ value: 'password', label: 'New password' },
					{ value: 'provider', label: 'Provider only' }
				]
			: [
					{ value: 'keep', label: 'No change' },
					{ value: 'invite', label: 'Send a link' },
					{ value: 'password', label: 'Set a password' }
				]
	);

	const hint = $derived.by(() => {
		switch (change) {
			case 'keep':
				return hasPassword
					? 'They keep their password, and any sign-in provider they have linked.'
					: 'They have no password: they sign in through a provider.';
			case 'invite':
				return emailReady
					? 'They get an email with a link to choose a password. A linked provider keeps working.'
					: 'You get a link to pass on. They choose a password with it. A linked provider keeps working.';
			case 'password':
				return 'Tell them the password yourself. It signs them out everywhere.';
			case 'provider':
				return `Their password stops working and they are signed out everywhere.${providerTwoFactor ? '' : ' Two-factor in BMuster goes with it, because the provider handles that.'} They must have linked a provider, or never have signed in.`;
		}
	});
</script>

<SegmentedControl label="How they sign in" {options} bind:value={change} />
{#if change === 'password'}
	<TextField
		label="New password (at least {MIN_PASSWORD_LENGTH} characters)"
		name="password"
		type="password"
		autocomplete="new-password"
		autocapitalize="off"
		required={true}
		error={undefined}
		bind:value={password}
	/>
{/if}
<p class="hint">{hint}</p>

<style>
	.hint {
		color: var(--muted);
		font-size: var(--text-xs);
	}
</style>

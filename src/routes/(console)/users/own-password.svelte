<script lang="ts">
	import SegmentedControl from '#lib/ui/segmented-control.svelte';
	import TextField from '#lib/ui/text-field.svelte';
	import type { SignInChange } from './user-requests.ts';

	/**
	 * Your own password in the edit form (SPEC-PHONE-SESSIONS part G): the current one is asked
	 * for, or, with none set, a sign-in within the last 10 minutes is what the server checks.
	 * Someone with a provider linked can drop the password (SPEC-ADMIN-SAFETY part 12).
	 */
	let {
		current = $bindable(),
		password = $bindable(),
		change = $bindable(),
		hasPassword,
		providerNames
	}: {
		current: string;
		password: string;
		change: SignInChange;
		hasPassword: boolean;
		/** The providers they have linked: with none, the password is their only way in. */
		providerNames: string[];
	} = $props();

	const ways: { value: SignInChange; label: string }[] = [
		{ value: 'keep', label: 'Password and provider' },
		{ value: 'provider', label: 'Provider only' }
	];
</script>

{#if hasPassword && providerNames.length > 0}
	<SegmentedControl label="How you sign in" options={ways} bind:value={change} />
{/if}
{#if change === 'provider'}
	<p class="hint">
		Your password stops working. You sign in with {providerNames.join(' or ')} only.
	</p>
{:else}
	{#if hasPassword}
		<TextField
			label="Current password"
			name="currentPassword"
			type="password"
			autocomplete="current-password"
			autocapitalize="off"
			required={false}
			error={undefined}
			bind:value={current}
		/>
	{/if}
	<TextField
		label={hasPassword ? 'New password (leave empty to keep the current one)' : 'New password'}
		name="password"
		type="password"
		autocomplete="new-password"
		autocapitalize="off"
		required={false}
		error={undefined}
		bind:value={password}
	/>
	<p class="hint">
		{hasPassword
			? 'A new password signs you out on every other browser and device.'
			: 'You have no password yet. You can set one if you signed in within the last 10 minutes.'}
	</p>
{/if}

<style>
	.hint {
		color: var(--muted);
		font-size: var(--text-xs);
	}
</style>

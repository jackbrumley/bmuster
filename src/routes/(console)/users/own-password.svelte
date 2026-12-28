<script lang="ts">
	import TextField from '#lib/ui/text-field.svelte';

	/**
	 * Your own password in the edit form (SPEC-PHONE-SESSIONS part G): the current one is asked
	 * for, or, with none set, a sign-in within the last 10 minutes is what the server checks.
	 */
	let {
		current = $bindable(),
		password = $bindable(),
		hasPassword
	}: { current: string; password: string; hasPassword: boolean } = $props();
</script>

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

<style>
	.hint {
		color: var(--muted);
		font-size: var(--text-xs);
	}
</style>

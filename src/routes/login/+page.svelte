<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import {
		IconBrandWindows,
		IconDeviceDesktopPlus,
		IconShieldLock
	} from '@tabler/icons-svelte-runes';
	import PublicPage from '#lib/shell/public-page.svelte';
	import Button from '#lib/ui/button.svelte';
	import Checkbox from '#lib/ui/checkbox.svelte';
	import TextField from '#lib/ui/text-field.svelte';
	import type { PageProps } from './$types';

	/** Password, or "Continue with" each enabled provider (SPEC-SIGN-IN 3). */
	let { data, form }: PageProps = $props();

	let email = $state('');
	let password = $state('');
	/** Keep me signed in on this device: for a password and for "Continue with" (SPEC-PHONE-SESSIONS part B). */
	let remember = $state(false);

	/** "Continue with": off to the provider, then back to the page that was asked for. */
	const returnQuery = $derived(
		new URLSearchParams({
			returnTo: data.returnTo,
			...(remember ? { remember: '1' } : {})
		}).toString()
	);
</script>

<PublicPage width="compact">
	<h1>Sign in</h1>

	<div class="remember">
		<Checkbox label="Keep me signed in on this device" error={undefined} bind:checked={remember} />
	</div>

	{#if data.providers.length > 0}
		<div class="providers">
			{#each data.providers as provider (provider.id)}
				<!-- A link, not a form: form-action would have to allow the provider the start
				     endpoint redirects to (SPEC-SIGN-IN S20). -->
				<a
					class="pill-link provider"
					href={resolve(`/auth/oidc/[id=uuid]/start?${returnQuery}`, { id: provider.id })}
					data-sveltekit-reload
				>
					{#if provider.kind === 'microsoft-entra'}
						<IconBrandWindows size={20} />
					{:else}
						<IconShieldLock size={20} />
					{/if}
					Continue with {provider.name}
				</a>
			{/each}
		</div>
		<p class="divider"><span>or with a password</span></p>
	{/if}

	<form
		class="form"
		method="POST"
		use:enhance={() =>
			async ({ update }) => {
				password = '';
				await update({ reset: false });
			}}
	>
		{#if form?.message !== undefined}
			<p class="problem" role="alert">{form.message}</p>
		{:else if data.timedOut}
			<p class="problem" role="alert">Your sign-in timed out. Sign in again.</p>
		{/if}
		<input type="hidden" name="remember" value={remember ? '1' : ''} />
		<TextField
			label="Email"
			name="email"
			type="email"
			autocomplete="username"
			autocapitalize="off"
			required={true}
			error={undefined}
			bind:value={email}
		/>
		<TextField
			label="Password"
			name="password"
			type="password"
			autocomplete="current-password"
			autocapitalize="off"
			required={true}
			error={undefined}
			bind:value={password}
		/>
		<Button variant="primary" size="large" type="submit" onclick={undefined}>Sign in</Button>
	</form>
	{#if data.canResetByEmail}
		<p class="forgot"><a href={resolve('/login/forgot')}>Forgot your password?</a></p>
	{/if}
	<!-- Someone enrolling a computer uses an enrolment code, not a password (SPEC-JOIN J14). -->
	<p class="divider"><span>Adding a computer?</span></p>
	<a class="pill-link join" href={resolve('/join')}
		><IconDeviceDesktopPlus size={20} />Enrol this computer with a code</a
	>
</PublicPage>

<style>
	h1 {
		margin-bottom: var(--space-6);
		font-size: var(--text-xl);
		font-weight: var(--weight-bold);
		text-align: center;
	}

	.remember {
		margin-bottom: var(--space-4);
	}

	.providers {
		display: grid;
		gap: var(--space-2);
	}

	.divider {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		margin: var(--space-6) 0;
		color: var(--muted);
		font-size: var(--text-xs);
	}

	.divider::before,
	.divider::after {
		content: '';
		flex: 1;
		height: 1px;
		background: var(--border);
	}

	.form {
		display: grid;
		gap: var(--space-4);
	}

	.forgot {
		margin-top: var(--space-4);
		font-size: var(--text-sm);
		text-align: center;
	}

	.forgot a {
		color: var(--brand);
	}

	.pill-link {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-2);
		min-height: 48px;
		padding: var(--space-2) var(--space-4);
		border: 1px solid var(--border);
		border-radius: var(--radius-pill);
		text-decoration: none;
	}

	.pill-link:hover {
		background: var(--surface-muted);
	}

	.provider {
		background: var(--surface-elevated);
		color: var(--text-soft);
		font-size: var(--text-base);
		font-weight: var(--weight-medium);
	}

	.join {
		color: var(--brand);
		font-weight: var(--weight-semibold);
	}

	.problem {
		padding: var(--space-3);
		border-radius: var(--radius-control);
		background: var(--danger-bg);
		color: var(--danger);
		font-size: var(--text-sm);
	}
</style>

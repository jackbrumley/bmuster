<script lang="ts">
	import Button from './button.svelte';
	import CopyField from './copy-field.svelte';
	import TextField from './text-field.svelte';
	import type { RecheckRequest } from '#lib/schemas/auth/recheck.ts';
	import { confirmation } from './confirm-action.svelte.ts';
	import { showOnTop } from './dialog-on-top.ts';

	/** Shows the question `confirmAction()` asks. Mounted once, in the console frame. */
	let dialog = $state<HTMLDialogElement | undefined>(undefined);

	const asking = $derived(
		confirmation.current.kind === 'asking' ? confirmation.current : undefined
	);

	/** Apart from what is asked, so one question replacing another leaves the dialog open. */
	const open = $derived(asking !== undefined);

	$effect(() => (dialog !== undefined && open ? showOnTop(dialog) : undefined));

	let typedText = $state('');
	let typedError = $state<string | undefined>(undefined);
	let secret = $state('');
	let secretError = $state<string | undefined>(undefined);

	/** Why the typed check does not pass yet, or undefined when it does. */
	function typedProblem(): string | undefined {
		switch (asking?.typed.kind) {
			case undefined:
			case 'none':
				return undefined;
			case 'text':
				return typedText.trim() === asking.typed.text
					? undefined
					: 'Type the name exactly as shown to confirm.';
			case 'count':
				return typedText.trim() === String(asking.typed.count)
					? undefined
					: `Type ${asking.typed.count} to confirm.`;
		}
	}

	/** What the person typed for the recent sign-in check, as the request carries it. */
	function recheckGiven(): RecheckRequest {
		switch (asking?.recheck) {
			case undefined:
			case 'none':
				return { kind: 'none' };
			case 'password':
				return { kind: 'password', password: secret };
			case 'code':
				return { kind: 'code', code: secret.trim() };
		}
	}

	function answer(yes: boolean): void {
		if (yes) {
			typedError = typedProblem();
			secretError =
				asking?.recheck === 'password' && secret === ''
					? 'Type your password.'
					: asking?.recheck === 'code' && secret.trim() === ''
						? 'Type the code from your authenticator app.'
						: undefined;
			if (typedError !== undefined || secretError !== undefined) {
				return;
			}
		}
		const recheck = recheckGiven();
		typedText = '';
		typedError = undefined;
		secret = '';
		secretError = undefined;
		asking?.answer(yes ? { kind: 'yes', recheck } : { kind: 'no' });
	}
</script>

<dialog
	bind:this={dialog}
	class="confirm"
	aria-labelledby="confirm-title"
	oncancel={(event) => {
		event.preventDefault();
		answer(false);
	}}
>
	{#if asking !== undefined}
		<!-- A form, so Enter in a box confirms. Its own words say what is missing, not the browser's. -->
		<form
			novalidate
			onsubmit={(event) => {
				event.preventDefault();
				answer(true);
			}}
		>
			<h2 id="confirm-title">{asking.options.title}</h2>
			<div class="body">
				<p>{asking.options.message}</p>
				{#if asking.typed.kind === 'text'}
					<div class="typed">
						<CopyField value={asking.typed.text} label="name" />
						<TextField
							label="Type the name above to confirm"
							name="confirm-name"
							type="text"
							autocomplete="off"
							autocapitalize="off"
							required={true}
							error={typedError}
							bind:value={typedText}
						/>
					</div>
				{:else if asking.typed.kind === 'count'}
					<div class="typed">
						<TextField
							label="Type {asking.typed.count}, the number of machines, to confirm"
							name="confirm-count"
							type="text"
							autocomplete="off"
							autocapitalize="off"
							required={true}
							error={typedError}
							bind:value={typedText}
						/>
					</div>
				{/if}
				{#if asking.recheck === 'password'}
					<div class="typed">
						<TextField
							label="Your password{asking.words.note}"
							name="confirm-password"
							type="password"
							autocomplete="current-password"
							autocapitalize="off"
							required={true}
							error={secretError ?? asking.words.error}
							bind:value={secret}
						/>
					</div>
				{:else if asking.recheck === 'code'}
					<div class="typed">
						<TextField
							label="Code from your authenticator app{asking.words.note}"
							name="confirm-code"
							type="one-time-code"
							autocomplete="one-time-code"
							autocapitalize="off"
							required={true}
							error={secretError ?? asking.words.error}
							bind:value={secret}
						/>
					</div>
				{/if}
			</div>
			<div class="actions">
				<Button
					variant="secondary"
					size="compact"
					type="button"
					onclick={() => {
						answer(false);
					}}
				>
					Cancel
				</Button>
				<Button variant={asking.tone} size="compact" type="submit" onclick={undefined}>
					{asking.options.confirmLabel}
				</Button>
			</div>
		</form>
	{/if}
</dialog>

<style>
	.confirm {
		width: min(26rem, calc(100vw - 32px));
		max-height: calc(100dvh - 32px);
		padding: 0;
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: var(--radius-modal);
		background: var(--surface-overlay);
		color: var(--text);
		box-shadow: var(--shadow-popover);
	}

	/* Only while open: a closed dialog must stay hidden. */
	.confirm[open] {
		display: flex;
	}

	/* As in every modal, the title and the buttons stay and what is between them scrolls. */
	form {
		display: flex;
		flex: 1;
		flex-direction: column;
		min-width: 0;
	}

	.body {
		min-height: 0;
		padding: 0 var(--space-6);
		overflow-y: auto;
		overscroll-behavior: contain;
	}

	.confirm::backdrop {
		background: var(--shadow-tint);
	}

	h2 {
		flex-shrink: 0;
		padding: var(--space-6) var(--space-6) var(--space-2);
		font-size: var(--text-lg);
		font-weight: var(--weight-bold);
	}

	p {
		margin-bottom: var(--space-6);
		color: var(--text-soft);
		font-size: var(--text-sm);
	}

	.typed {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-2);
		margin-bottom: var(--space-6);
	}

	.actions {
		display: flex;
		flex-shrink: 0;
		justify-content: flex-end;
		gap: var(--space-2);
		padding: 0 var(--space-6) var(--space-6);
	}
</style>

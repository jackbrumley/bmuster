<script lang="ts">
	import { formatRelative } from '#lib/utils/format.ts';
	import Button from '#lib/ui/button.svelte';
	import Panel from '#lib/ui/panel.svelte';
	import TextField from '#lib/ui/text-field.svelte';
	import { showToast } from '#lib/ui/toast.svelte.ts';
	import { resumeUser } from './user-requests.ts';

	/**
	 * A paused person (SPEC-RISKY-ACTIONS part 2): why it happened, and letting them work again with
	 * a note. The password comes first: whoever caused the pause may still know it.
	 */
	let {
		user,
		reason,
		pausedIso,
		now,
		own,
		onresumed
	}: {
		user: { id: string; name: string };
		reason: string;
		pausedIso: string;
		now: number;
		own: boolean;
		onresumed: () => void;
	} = $props();

	let note = $state('');
	let busy = $state(false);
	let problem = $state<string | undefined>(undefined);

	async function resume(): Promise<void> {
		busy = true;
		const result = await resumeUser(user.id, note);
		busy = false;
		if (!result.ok) {
			problem = result.message;
			return;
		}
		showToast(`${user.name} can work again.`, 'success');
		onresumed();
	}
</script>

<Panel
	heading="Paused {formatRelative(pausedIso, now)}"
	actions={undefined}
	tone="danger"
	padding="normal"
>
	<p>{reason}</p>
	{#if own}
		<p>Another admin has to let it work again.</p>
	{:else}
		<p>
			First ask {user.name} whether this was them. If you are not sure, set a new password and reset their
			two-factor sign-in before you go on: someone else may have both.
		</p>
		<TextField
			label="What did you find? It goes to Activity."
			name="note"
			type="text"
			autocomplete="off"
			autocapitalize="sentences"
			required={true}
			error={problem}
			bind:value={note}
		/>
		<Button
			variant="secondary"
			size="compact"
			type="button"
			onclick={busy || note.trim() === '' ? undefined : () => void resume()}
		>
			{busy ? 'Saving…' : 'Let this account work again'}
		</Button>
	{/if}
</Panel>

<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { ApprovalDecide, HeldFileSummary } from '#lib/domain/commands/assistant-runs.ts';
	import { recheckAsk } from '#lib/domain/auth/sign-in-check.ts';
	import { fileActionDecidedSchema } from '#lib/schemas/commands/approvals.ts';
	import Button from '#lib/ui/button.svelte';
	import { confirmWithChecks } from '#lib/ui/confirm-action.svelte.ts';
	import Notice from '#lib/ui/notice.svelte';
	import PageHeader from '#lib/ui/page-header.svelte';
	import Panel from '#lib/ui/panel.svelte';
	import TextField from '#lib/ui/text-field.svelte';
	import { showToast } from '#lib/ui/toast.svelte.ts';
	import { apiRequest } from '#lib/utils/api-client.ts';

	/** A file action a rule holds (SPEC-RISKY-ACTIONS): what it is, who asked, and the decision. */
	let { request, decide: ruling }: { request: HeldFileSummary; decide: ApprovalDecide } = $props();

	let note = $state('');
	const machine = $derived(request.machineNames.join(', '));

	async function decide(what: 'approve' | 'deny', body: object, done: string): Promise<void> {
		const result = await apiRequest({
			method: 'POST',
			url: resolve(`/api/approvals/file-actions/[id=uuid]/${what}`, { id: request.requestId }),
			body,
			reply: fileActionDecidedSchema
		});
		showToast(result.ok ? done : result.message, result.ok ? 'success' : 'error');
		if (result.ok) {
			await goto(resolve('/(console)/approvals'));
		}
	}

	async function approve(): Promise<void> {
		if (ruling.kind !== 'yes') {
			return;
		}
		const answer = await confirmWithChecks({
			title: `Let ${request.requestedBy} do this once?`,
			message: `${request.description}, on ${machine}. They have 30 minutes to do it.`,
			confirmLabel: 'Approve',
			typedCount: null,
			recheck: recheckAsk(ruling.signIn)
		});
		if (answer.kind === 'yes') {
			await decide(
				'approve',
				{ recheck: answer.recheck },
				`Approved. ${request.requestedBy} can do it now, once.`
			);
		}
	}
</script>

<PageHeader
	title="Approve a file action?"
	summary="A risky-action rule holds this. Nothing has happened on the machine."
	actions={undefined}
/>

<Notice tone="warning" title="Held by the rule “{request.heldRule}”">
	<p>
		Approve it only if you know why {request.requestedBy} needs it. Ask them if you are not sure: someone
		else may be using their account.
	</p>
</Notice>

<Panel heading={machine} actions={undefined} tone="normal" padding="normal">
	<div class="body">
		<p class="action">{request.description}</p>
		<p class="meta">
			{request.requestedBy} · asked {new Date(request.requestedIso).toLocaleString('en-AU')} · expires
			{new Date(request.expiresIso).toLocaleTimeString('en-AU')}
		</p>
		{#if ruling.kind === 'no'}
			<Notice tone="info" title="You cannot approve this">
				<p>{ruling.why}</p>
			</Notice>
		{:else if ruling.signIn.kind === 'sign-in-again'}
			<Notice tone="info" title="Sign in again to approve">
				<p>You signed in more than 10 minutes ago. Sign out and in again, then approve it.</p>
			</Notice>
		{/if}
		<TextField
			label="Note, if you deny it (optional)"
			name="note"
			type="text"
			autocomplete="off"
			autocapitalize="sentences"
			required={false}
			error={undefined}
			bind:value={note}
		/>
		<div class="actions">
			<Button
				variant="danger"
				size="compact"
				type="button"
				onclick={() => void decide('deny', { note }, 'Denied. Nothing happened on the machine.')}
			>
				Deny
			</Button>
			{#if ruling.kind === 'yes' && ruling.signIn.kind !== 'sign-in-again'}
				<Button variant="primary" size="compact" type="button" onclick={() => void approve()}>
					Approve once
				</Button>
			{/if}
		</div>
	</div>
</Panel>

<style>
	.body {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-4);
	}

	.action {
		font-family: var(--font-mono);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}

	.meta {
		color: var(--muted);
		font-size: var(--text-xs);
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: var(--space-2);
	}
</style>

<script lang="ts">
	import { refreshAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { refusalLabel } from '#lib/domain/security/address-blocking.ts';
	import {
		addressActivitySchema,
		addressRuleRequestSchema,
		type AddressActivity
	} from '#lib/schemas/security/address-rules.ts';
	import Button from '#lib/ui/button.svelte';
	import { confirmAction } from '#lib/ui/confirm-action.svelte.ts';
	import ListCard from '#lib/ui/list-card.svelte';
	import ListRow from '#lib/ui/list-row.svelte';
	import Panel from '#lib/ui/panel.svelte';
	import SegmentedControl from '#lib/ui/segmented-control.svelte';
	import TextField from '#lib/ui/text-field.svelte';
	import { showToast } from '#lib/ui/toast.svelte.ts';
	import { apiRequest } from '#lib/utils/api-client.ts';
	import { formatRelative } from '#lib/utils/format.ts';

	/**
	 * Who is being refused, who is blocked now, and the addresses an admin always allows or always
	 * blocks (SPEC-SECURITY-TAB 2 and 3). The server asks who you are for each change.
	 */
	let { activity, now }: { activity: AddressActivity; now: number } = $props();

	type Attempt = AddressActivity['attempts'][number];
	type Block = AddressActivity['blocks'][number];
	type Rule = AddressActivity['rules'][number];

	let draft = $state('');
	let action = $state<Rule['action']>('block');
	let error = $state<string | undefined>(undefined);
	let busy = $state(false);

	const rulesUrl = resolve('/api/settings/addresses');

	async function send(
		method: 'PUT' | 'DELETE' | 'POST',
		url: string,
		body: object,
		done: string
	): Promise<string | undefined> {
		busy = true;
		const result = await apiRequest({ method, url, body, reply: addressActivitySchema });
		busy = false;
		if (!result.ok) {
			return result.message;
		}
		showToast(done, 'success');
		await refreshAll();
		return undefined;
	}

	/** Shows a refusal as a toast, for the buttons in the lists. */
	async function press(...request: Parameters<typeof send>): Promise<void> {
		const problem = await send(...request);
		if (problem !== undefined) {
			showToast(problem, 'error');
		}
	}

	async function add(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (busy) {
			return;
		}
		const parsed = addressRuleRequestSchema.safeParse({ range: draft, action });
		if (!parsed.success) {
			error = parsed.error.issues[0]?.message;
			return;
		}
		const words = action === 'block' ? 'always blocked' : 'always allowed';
		error = await send('PUT', rulesUrl, parsed.data, `${parsed.data.range} is ${words}.`);
		if (error === undefined) {
			draft = '';
		}
	}

	async function alwaysBlock(address: string): Promise<void> {
		const yes = await confirmAction({
			title: `Always block ${address}?`,
			message:
				'Nobody can open BMuster from this address until you remove the rule. Agents still connect.',
			confirmLabel: 'Always block'
		});
		if (yes) {
			await press(
				'PUT',
				rulesUrl,
				{ range: address, action: 'block' },
				`${address} is always blocked.`
			);
		}
	}

	const ruled = (address: string): boolean => activity.rules.some((rule) => rule.range === address);
</script>

{#snippet blockRow(block: Block)}
	<ListRow action={{ kind: 'static' }} align="start" dimmed={false}>
		<div class="body">
			<code>{block.address}</code>
			<p>
				{block.watched ? 'Would be blocked' : 'Blocked'} until {new Date(
					block.untilIso
				).toLocaleString('en-AU')} · {refusalLabel(block.reason)}
			</p>
		</div>
		<Button
			variant="secondary"
			size="compact"
			type="button"
			onclick={busy
				? undefined
				: () =>
						void press(
							'POST',
							resolve('/api/settings/addresses/unblock'),
							{ range: block.address },
							`${block.address} is not blocked any more.`
						)}>Unblock</Button
		>
	</ListRow>
{/snippet}

{#snippet attemptRow(attempt: Attempt)}
	<ListRow action={{ kind: 'static' }} align="start" dimmed={false}>
		<div class="body">
			{#if attempt.together}
				<strong>Other addresses, counted together</strong>
			{:else}
				<code>{attempt.address}</code>
			{/if}
			<p>
				{attempt.total.toLocaleString('en-AU')} refused · last {formatRelative(
					attempt.lastIso,
					now
				)}
			</p>
			<ul>
				{#each attempt.kinds as kind (kind.kind)}
					<li>
						{refusalLabel(kind.kind)}: {kind.count.toLocaleString('en-AU')}
						{#if kind.path !== ''}<code>{kind.path}</code>{/if}
					</li>
				{/each}
			</ul>
		</div>
		{#if !attempt.together && !ruled(attempt.address)}
			<Button
				variant="secondary"
				size="compact"
				type="button"
				onclick={busy ? undefined : () => void alwaysBlock(attempt.address)}>Always block</Button
			>
		{/if}
	</ListRow>
{/snippet}

{#snippet ruleRow(rule: Rule)}
	<ListRow action={{ kind: 'static' }} align="center" dimmed={false}>
		<div class="body">
			<code>{rule.range}</code>
			<p>{rule.action === 'allow' ? 'Always allowed' : 'Always blocked'}</p>
		</div>
		<Button
			variant="secondary"
			size="compact"
			type="button"
			onclick={busy
				? undefined
				: () =>
						void press(
							'DELETE',
							rulesUrl,
							{ range: rule.range },
							`The rule for ${rule.range} is gone.`
						)}>Remove</Button
		>
	</ListRow>
{/snippet}

<ListCard
	heading="Blocked now"
	actions={undefined}
	label="Blocked now"
	items={activity.blocks}
	key={(block: Block) => block.address}
	row={blockRow}
	empty="No address is blocked."
/>

<ListCard
	heading="Refused in the last 7 days"
	actions={undefined}
	label="Refused in the last 7 days"
	items={activity.attempts}
	key={(attempt: Attempt) => attempt.address}
	row={attemptRow}
	empty="Nothing was refused."
/>

<ListCard
	heading="Always allowed or blocked"
	actions={undefined}
	label="Always allowed or blocked"
	items={activity.rules}
	key={(rule: Rule) => rule.range}
	row={ruleRow}
	empty="No addresses are listed."
/>

<Panel heading="Add an address" actions={undefined} tone="normal" padding="normal">
	<form onsubmit={add}>
		<TextField
			label="Address or range"
			name="range"
			type="text"
			autocomplete="off"
			autocapitalize="off"
			required={false}
			{error}
			bind:value={draft}
		/>
		<SegmentedControl
			label="What to do"
			options={[
				{ value: 'block', label: 'Always block' },
				{ value: 'allow', label: 'Always allow' }
			]}
			bind:value={action}
		/>
		<p class="hint">
			Always allow your office’s address, so mistakes there never block it. An address looks like
			203.0.113.7, a range like 203.0.113.0/24.
		</p>
		<div class="actions">
			<Button variant="secondary" size="compact" type="submit" onclick={undefined}>Add</Button>
		</div>
	</form>
</Panel>

<style>
	.body {
		display: grid;
		flex: 1;
		gap: var(--space-1);
		min-width: 0;
		overflow-wrap: anywhere;
	}

	p,
	li {
		color: var(--muted);
		font-size: var(--text-sm);
	}

	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	code {
		font-family: var(--font-mono);
		overflow-wrap: anywhere;
	}

	form {
		display: grid;
		gap: var(--space-3);
	}

	.hint {
		font-size: var(--text-xs);
	}

	.actions {
		display: flex;
		justify-content: flex-end;
	}
</style>

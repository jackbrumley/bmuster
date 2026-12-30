<script lang="ts">
	import { refreshAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import {
		AI_REACHES,
		aiReachLabel,
		type AiAccessView,
		type AiReach
	} from '#lib/domain/mcp/mcp.ts';
	import { aiAccessReplySchema, unattendedReplySchema } from '#lib/schemas/mcp/console.ts';
	import { confirmAction } from '#lib/ui/confirm-action.svelte.ts';
	import Notice from '#lib/ui/notice.svelte';
	import Panel from '#lib/ui/panel.svelte';
	import SegmentedControl from '#lib/ui/segmented-control.svelte';
	import { showToast } from '#lib/ui/toast.svelte.ts';
	import { apiRequest } from '#lib/utils/api-client.ts';

	/**
	 * What AI assistants may reach (SPEC-MCP M60, M61): the admin's choice, and each person's real
	 * numbers; and whether AI may run saved commands without approval at all
	 * (SPEC-SAVED-COMMANDS SC21).
	 */
	let { access, unattended }: { access: AiAccessView; unattended: boolean } = $props();

	const ON_OFF: { value: 'on' | 'off'; label: string }[] = [
		{ value: 'on', label: 'On' },
		{ value: 'off', label: 'Off' }
	];

	const REACHES: { value: AiReach; label: string }[] = AI_REACHES.map((reach) => ({
		value: reach,
		label: aiReachLabel(reach)
	}));

	function reachAbout(reach: AiReach): string {
		switch (reach) {
			case 'rules':
				return 'An assistant reaches a machine only when an access rule gives its person AI can view or AI commands there.';
			case 'view':
				return 'An assistant can read every machine its person can see. It cannot ask to run anything. No access rule is needed.';
			case 'ask':
				return 'An assistant can read every machine its person can see, and ask to run commands where that person holds Run commands. Each command still waits for approval, except saved commands an admin lets AI run. No access rule is needed.';
		}
	}

	function machinesText(count: number): string {
		return `${String(count)} ${count === 1 ? 'machine' : 'machines'}`;
	}

	async function setReach(current: AiReach, picked: AiReach | null): Promise<void> {
		if (picked === null || picked === current) {
			return;
		}
		if (picked !== 'rules') {
			const yes = await confirmAction({
				title:
					picked === 'view'
						? 'Let assistants read every machine their person can see?'
						: 'Let assistants ask to run commands wherever their person may?',
				message: `${reachAbout(picked)} An admin can see every machine, so an admin’s assistant can too. Nobody gets new access themselves.`,
				confirmLabel: picked === 'view' ? 'Let assistants read' : 'Let assistants ask'
			});
			if (!yes) {
				return;
			}
		}
		const result = await apiRequest({
			method: 'PUT',
			url: resolve('/api/mcp/ai-access'),
			body: { reach: picked },
			reply: aiAccessReplySchema
		});
		showToast(
			result.ok ? 'What assistants may reach is saved.' : result.message,
			result.ok ? 'success' : 'error'
		);
		await refreshAll();
	}

	async function setUnattended(picked: 'on' | 'off' | null): Promise<void> {
		if (picked === null || (picked === 'on') === unattended) {
			return;
		}
		const result = await apiRequest({
			method: 'PUT',
			url: resolve('/api/mcp/unattended'),
			body: { allowed: picked === 'on' },
			reply: unattendedReplySchema
		});
		showToast(
			result.ok
				? picked === 'on'
					? 'Saved commands an admin lets AI run may run without approval.'
					: 'Every saved command an assistant asks for now waits for approval.'
				: result.message,
			result.ok ? 'success' : 'error'
		);
		await refreshAll();
	}
</script>

<Panel heading="What AI can reach" actions={undefined} tone="normal" padding="normal">
	{#if access.kind === 'no-group'}
		<p class="lead">Choose who may connect an AI assistant first.</p>
	{:else}
		<p class="lead">
			An assistant acts as the person who connected it. It never reaches a machine that person
			cannot see, and never asks to run a command where they may not.
		</p>
		<SegmentedControl
			label="What may assistants reach?"
			options={REACHES}
			bind:value={
				() => access.reach, (picked: AiReach | null) => void setReach(access.reach, picked)
			}
		/>
		<p class="lead">
			{reachAbout(access.reach)}
			{#if access.reach === 'rules'}
				Add them on <a href={resolve('/(console)/access')}>Access rules</a>.
			{/if}
		</p>
		{#if access.people.length === 0}
			<p class="lead">Nobody is in the group of people who may connect an assistant.</p>
		{:else}
			<ul class="people" aria-label="What each person’s assistant reaches">
				{#each access.people as person (person.userId)}
					<li>
						<span class="name">{person.name}</span>
						<span class="lead">
							Can see {machinesText(person.canView)}, can ask to run commands on {machinesText(
								person.canAsk
							)}
						</span>
					</li>
				{/each}
			</ul>
		{/if}
		{#if access.allMachinesRule.kind === 'rule'}
			<Notice tone="warning" title="An access rule opens every machine">
				<p>
					The rule for {access.allMachinesRule.groupName} on All machines lets the people see every machine
					too, not only their assistants. If that is not what you want, change it on
					<a href={resolve('/(console)/access')}>Access rules</a>.
				</p>
			</Notice>
		{/if}
	{/if}
</Panel>

<Panel
	heading="Allow AI to run saved commands without approval"
	actions={undefined}
	tone="normal"
	padding="normal"
>
	<p class="lead">
		On: a saved command whose own switch lets AI run it runs at once, when the person may run
		commands on every machine. Off: every saved command an assistant asks for waits for approval.
		Stop all AI access stops them too.
	</p>
	<SegmentedControl
		label="Allow AI to run saved commands without approval"
		options={ON_OFF}
		bind:value={() => (unattended ? 'on' : 'off'), setUnattended}
	/>
</Panel>

<style>
	.people {
		display: grid;
		gap: var(--space-2);
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.people li {
		display: grid;
		overflow-wrap: anywhere;
	}

	.name {
		font-weight: var(--weight-semibold);
	}

	.lead {
		color: var(--muted);
		font-size: var(--text-sm);
	}

	a {
		color: var(--brand);
	}
</style>

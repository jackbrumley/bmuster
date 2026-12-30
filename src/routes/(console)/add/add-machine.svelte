<script lang="ts">
	import {
		IconArrowLeft,
		IconPackages,
		IconTerminal2,
		IconUserCheck
	} from '@tabler/icons-svelte-runes';
	import type { AgentDownload } from '#lib/domain/machines/agent-release.ts';
	import type { Hosting } from '#lib/domain/settings/hosting.ts';
	import type { LocalTlsStatus } from '#lib/domain/settings/local-tls.ts';
	import Button from '#lib/ui/button.svelte';
	import Panel from '#lib/ui/panel.svelte';
	import AddressCheck from './address-check.svelte';
	import InstallCommand from './install-command.svelte';
	import PhoneSupport from './phone-support.svelte';
	import RolloutCode from './rollout-code.svelte';

	/**
	 * Add a machine, one question at a time (SPEC-INSTALL-OPTIONS M6): how the agent gets there,
	 * then only the steps for that way.
	 */
	let {
		origin,
		downloads,
		devServer,
		localTls,
		hosting,
		machineGroups
	}: {
		/** This server's address, as the machine will reach it. */
		origin: string;
		downloads: AgentDownload[];
		/** Running under `npm run dev`: hints name the developer's commands. */
		devServer: boolean;
		localTls: LocalTlsStatus;
		hosting: Hosting | null;
		/** Groups a join code can put the machine in (not All machines). */
		machineGroups: { id: string; name: string }[];
	} = $props();

	const ways = [
		{
			id: 'person',
			label: 'Enrolment code',
			help: 'Someone is at the computer. They open a page, enter a short code and follow the steps.',
			icon: IconUserCheck
		},
		{
			id: 'command',
			label: 'Command',
			help: 'You can run a command on the computer as an administrator.',
			icon: IconTerminal2
		},
		{
			id: 'deployment',
			label: 'Deployment tool',
			help: 'Many computers at once, with Intune, Group Policy or Ansible.',
			icon: IconPackages
		}
	] as const;

	let way = $state<(typeof ways)[number]['id'] | null>(null);
	let personGroupIds = $state<string[]>([]);
</script>

{#if way === null}
	<Panel
		heading="How will you install the agent?"
		actions={undefined}
		tone="normal"
		padding="normal"
	>
		<div class="ways">
			{#each ways as item (item.id)}
				<button data-raw-button="card" type="button" class="way" onclick={() => (way = item.id)}>
					<item.icon size={24} stroke={1.75} />
					<span class="words">
						<span class="name">{item.label}</span>
						<span class="help">{item.help}</span>
					</span>
				</button>
			{/each}
		</div>
	</Panel>
{:else}
	<div>
		<Button variant="secondary" size="compact" type="button" onclick={() => (way = null)}>
			<IconArrowLeft size={18} /> Choose another way
		</Button>
	</div>
	<AddressCheck {origin} {hosting} {localTls} />
	{#if way === 'person'}
		<PhoneSupport
			{origin}
			machineGroupIds={personGroupIds}
			{machineGroups}
			onMachineGroupsChange={(ids: string[]) => {
				personGroupIds = ids;
			}}
		/>
	{:else if way === 'command'}
		<InstallCommand {origin} {downloads} {devServer} {localTls} {machineGroups} />
	{:else}
		<RolloutCode {origin} {downloads} {devServer} {localTls} {machineGroups} />
	{/if}
{/if}

<style>
	.ways {
		display: grid;
		gap: var(--space-3);
	}

	.way {
		display: flex;
		align-items: center;
		gap: var(--space-4);
		padding: var(--space-4);
		border: 1px solid var(--border);
		border-radius: var(--radius-inner);
		background: var(--surface);
		color: var(--brand);
		text-align: left;
		cursor: pointer;
	}

	.way:hover {
		border-color: var(--brand);
	}

	.way :global(svg) {
		flex-shrink: 0;
	}

	.words {
		display: grid;
		gap: var(--space-1);
		min-width: 0;
	}

	.name {
		color: var(--text);
		font-size: var(--text-base);
		font-weight: var(--weight-semibold);
	}

	.help {
		color: var(--text-soft);
		font-size: var(--text-sm);
	}
</style>

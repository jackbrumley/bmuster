<script lang="ts">
	import { IconKey } from '@tabler/icons-svelte-runes';
	import {
		manualInstallCommand,
		WINDOWS_NEEDED,
		type AgentDownload
	} from '#lib/domain/machines/agent-release.ts';
	import type { OsFamily } from '#lib/domain/machines/machine.ts';
	import { installPin, type LocalTlsStatus } from '#lib/domain/settings/local-tls.ts';
	import Button from '#lib/ui/button.svelte';
	import CopyField from '#lib/ui/copy-field.svelte';
	import Panel from '#lib/ui/panel.svelte';
	import SegmentedControl from '#lib/ui/segmented-control.svelte';
	import AgentFile from './agent-file.svelte';
	import CertificatePin from './certificate-pin.svelte';
	import JoinCodeStatus from './join-code-status.svelte';
	import MachineGroupPicker from './machine-group-picker.svelte';
	import OsPicker from './os-picker.svelte';
	import { makeJoinCode, type CodeState } from './join-code.ts';

	/**
	 * Add machine, "Deployment tool" (SPEC-INSTALL-OPTIONS M4): one download pushed to
	 * many machines, each running the same command with one roll-out code
	 * (up to 100 machines, up to 7 days; SPEC-ENROLMENT decision 13.2).
	 */
	let {
		origin,
		downloads,
		devServer,
		localTls,
		machineGroups
	}: {
		origin: string;
		downloads: AgentDownload[];
		devServer: boolean;
		localTls: LocalTlsStatus;
		machineGroups: { id: string; name: string }[];
	} = $props();

	let os = $state<OsFamily | null>(null);
	const pin = $derived(installPin(localTls));

	const useOptions = [
		{ value: '10', label: '10' },
		{ value: '25', label: '25' },
		{ value: '50', label: '50' },
		{ value: '100', label: '100' }
	] as const;
	const lifeOptions = [
		{ value: '60', label: '1 hour' },
		{ value: '1440', label: '1 day' },
		{ value: '10080', label: '7 days' }
	] as const;

	let uses = $state<(typeof useOptions)[number]['value']>('25');
	let minutes = $state<(typeof lifeOptions)[number]['value']>('1440');
	let rollout = $state<CodeState>({ kind: 'none' });
	let groupIds = $state<string[]>([]);

	async function makeRollout(): Promise<void> {
		rollout = { kind: 'making' };
		rollout = await makeJoinCode(Number(uses), Number(minutes), groupIds);
	}

	function expiry(iso: string): string {
		return new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
	}
</script>

<Panel heading="Use a deployment tool" actions={undefined} tone="normal" padding="normal">
	<p class="intro">
		Push the agent file to every machine and run one command on each, as administrator (root or
		SYSTEM). One roll-out code works for up to 100 machines, for up to 7 days. Each machine still
		gets its own identity.
	</p>
	<OsPicker bind:value={os} />

	{#if os === null}
		<p class="hint">Choose the machines' operating system to see the steps.</p>
	{:else if os === 'macos'}
		<p class="hint">The macOS agent is not built yet.</p>
	{:else}
		{#if localTls.on}
			<CertificatePin {localTls} />
		{/if}
		<h3>1. Download the agent file</h3>
		<AgentFile {os} {downloads} {devServer} />
		{#if os === 'windows'}
			<p class="hint">Needs {WINDOWS_NEEDED}.</p>
		{/if}

		<h3>2. Make a roll-out code</h3>
		<SegmentedControl label="Machines" options={useOptions} bind:value={uses} />
		<SegmentedControl label="Valid for" options={lifeOptions} bind:value={minutes} />
		<MachineGroupPicker
			groups={machineGroups}
			selected={groupIds}
			onchange={(ids: string[]) => {
				groupIds = ids;
			}}
		/>
		<div>
			<Button
				variant="secondary"
				size="compact"
				type="button"
				onclick={() => {
					void makeRollout();
				}}
			>
				<IconKey size={18} />
				{rollout.kind === 'making' ? 'Making…' : 'Make a roll-out code'}
			</Button>
		</div>
		{#if rollout.kind === 'ready'}
			<div class="join-code">
				<p class="code">{rollout.code}</p>
				<p class="hint">
					Works for {rollout.maxUses} machines until {expiry(rollout.expiresAtIso)}.
				</p>
			</div>
			<JoinCodeStatus codeId={rollout.id} mode={{ kind: 'rollout' }} />
			<h3>3. Run this beside the file on every machine</h3>
			<CopyField
				value={manualInstallCommand(os, origin, rollout.code, pin)}
				label="roll-out install command"
			/>
		{:else if rollout.kind === 'failed'}
			<p class="error">{rollout.message}</p>
		{/if}
	{/if}
</Panel>

<style>
	h3 {
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}

	.intro {
		color: var(--text-soft);
		font-size: var(--text-sm);
	}

	.hint {
		color: var(--muted);
		font-size: var(--text-xs);
	}

	.code {
		color: var(--text);
		font-family: var(--font-mono);
		font-size: var(--text-sm);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-caps);
		text-align: center;
	}

	.join-code {
		text-align: center;
	}

	.error {
		color: var(--danger);
		font-size: var(--text-sm);
	}
</style>

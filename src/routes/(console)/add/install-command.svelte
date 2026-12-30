<script lang="ts">
	import { onMount } from 'svelte';
	import { IconKey, IconRefresh } from '@tabler/icons-svelte-runes';
	import {
		hasBuildFor,
		oneLineInstallCommand,
		WINDOWS_NEEDED,
		type AgentDownload
	} from '#lib/domain/machines/agent-release.ts';
	import type { OsFamily } from '#lib/domain/machines/machine.ts';
	import { installPin, type LocalTlsStatus } from '#lib/domain/settings/local-tls.ts';
	import Button from '#lib/ui/button.svelte';
	import CopyField from '#lib/ui/copy-field.svelte';
	import Panel from '#lib/ui/panel.svelte';
	import RadarSpinner from '#lib/ui/radar-spinner.svelte';
	import CertificatePin from './certificate-pin.svelte';
	import InstallManually from './install-manually.svelte';
	import JoinCodeStatus from './join-code-status.svelte';
	import MachineGroupPicker from './machine-group-picker.svelte';
	import OsPicker from './os-picker.svelte';
	import { makeJoinCode, type CodeState } from './join-code.ts';

	/**
	 * Add machine, "Command" (SPEC-ENROLMENT 4, SPEC-INSTALL-OPTIONS): a single-use join code and a
	 * one-line install command, with the file to download underneath for when it does not work. In
	 * local network mode the commands carry the certificate pin (L5, L6).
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

	let joinCode = $state<CodeState>({ kind: 'none' });
	let groupIds = $state<string[]>([]);
	let target = $state<OsFamily | null>(null);
	const pin = $derived(installPin(localTls));

	async function makeCode(): Promise<void> {
		joinCode = { kind: 'making' };
		joinCode = await makeJoinCode(1, 60, groupIds);
	}

	/** A code carries its groups, so choosing other groups makes a new code. */
	function chooseGroups(ids: string[]): void {
		groupIds = ids;
		void makeCode();
	}

	// A code is ready as soon as this opens, so the commands below are complete straight away.
	onMount(() => {
		void makeCode();
	});

	function expiryTime(iso: string): string {
		return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
	}
</script>

<Panel heading="Run a command" actions={undefined} tone="normal" padding="normal">
	<MachineGroupPicker groups={machineGroups} selected={groupIds} onchange={chooseGroups} />
	<div class="code-row">
		<div>
			<p class="label">Join code</p>
			{#if joinCode.kind === 'ready'}
				<p class="code">{joinCode.code}</p>
				<p class="hint">Works once. Expires at {expiryTime(joinCode.expiresAtIso)}.</p>
				<JoinCodeStatus
					codeId={joinCode.id}
					mode={{
						kind: 'single',
						onNewCode: () => {
							void makeCode();
						}
					}}
				/>
			{:else if joinCode.kind === 'failed'}
				<p class="error">{joinCode.message}</p>
			{:else}
				<p class="hint"><RadarSpinner size="small" /> Making a join code</p>
			{/if}
		</div>
		<Button
			variant="secondary"
			size="compact"
			type="button"
			onclick={() => {
				void makeCode();
			}}
		>
			{#if joinCode.kind === 'failed'}
				<IconKey size={18} /> Try again
			{:else}
				<IconRefresh size={18} /> New code
			{/if}
		</Button>
	</div>

	<OsPicker bind:value={target} />

	{#if target === null}
		<p class="hint">Choose the computer's operating system to see its command.</p>
	{:else if target === 'macos'}
		<p class="hint">The macOS agent is not built yet.</p>
	{:else if !hasBuildFor(target, downloads)}
		<div class="step">
			<p class="error">
				This server has no {target === 'windows' ? 'Windows' : 'Linux'} agent yet, so the install command
				would fail.
			</p>
			<p class="hint">
				{#if target === 'windows'}
					Windows agents are built by the release workflow on GitHub.
				{:else if devServer}
					Run <code>npm run agent:release-local</code> to build one for this computer.
				{:else}
					Install a release of BMuster that includes the agents.
				{/if}
			</p>
		</div>
	{:else if joinCode.kind === 'ready'}
		{#if localTls.on}
			<CertificatePin {localTls} />
		{/if}
		<div class="step">
			<p class="label">
				{target === 'windows'
					? 'Run in Command Prompt or PowerShell as administrator'
					: 'Run in a terminal'}
			</p>
			<CopyField
				value={oneLineInstallCommand(target, origin, joinCode.code, pin)}
				label="install command"
			/>
			{#if target === 'windows'}
				<p class="hint">
					Needs {WINDOWS_NEEDED}.{#if pin.kind === 'pin'}
						Before version 1803, Windows has no curl.exe: use the agent file below.{/if}
				</p>
			{/if}
		</div>
		<InstallManually os={target} {origin} code={joinCode.code} {downloads} {devServer} {pin} />
	{/if}
</Panel>

<style>
	/* Centred like the enrolment code above it: label, code, expiry, status, then New code. */
	.code-row {
		display: grid;
		justify-items: center;
		gap: var(--space-3);
		text-align: center;
	}

	.code-row > div {
		display: grid;
		justify-items: center;
		gap: var(--space-1);
	}

	.label {
		color: var(--muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
	}

	.code {
		font-family: var(--font-mono);
		font-size: var(--text-2xl);
		font-weight: var(--weight-bold);
		letter-spacing: var(--tracking-caps);
		text-align: center;
	}

	.hint {
		color: var(--muted);
		font-size: var(--text-xs);
	}

	.error {
		color: var(--danger);
		font-size: var(--text-sm);
	}

	.step {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-2);
	}
</style>

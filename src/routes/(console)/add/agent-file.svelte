<script lang="ts">
	import { resolve } from '$app/paths';
	import { IconDownload } from '@tabler/icons-svelte-runes';
	import type { AgentDownload, AgentTarget } from '#lib/domain/machines/agent-release.ts';
	import CopyField from '#lib/ui/copy-field.svelte';
	import SegmentedControl from '#lib/ui/segmented-control.svelte';
	import { formatBytes } from '#lib/utils/format.ts';

	/** The agent's file for one system: its processor, download and SHA-256 (SPEC-INSTALL-OPTIONS M2). */
	let {
		os,
		downloads,
		devServer
	}: {
		os: 'linux' | 'windows';
		downloads: AgentDownload[];
		devServer: boolean;
	} = $props();

	/** The processor is the admin's choice: nothing is picked until they pick it. */
	type TargetChoice = { kind: 'none' } | { kind: 'chosen'; target: AgentTarget };

	let linuxChoice = $state<TargetChoice>({ kind: 'none' });

	const linuxTargets = [
		{ value: 'x86_64-unknown-linux-gnu', label: 'x86_64 (Intel, AMD)' },
		{ value: 'aarch64-unknown-linux-gnu', label: 'aarch64 (ARM)' }
	] as const;

	// Windows has one build, so it is chosen straight away.
	const choice = $derived<TargetChoice>(
		os === 'windows' ? { kind: 'chosen', target: 'x86_64-pc-windows-msvc' } : linuxChoice
	);

	function chooseLinux(target: AgentTarget | null): void {
		linuxChoice = target === null ? { kind: 'none' } : { kind: 'chosen', target };
	}

	function downloadFor(target: AgentTarget): AgentDownload {
		return downloads.find((item) => item.target === target) ?? { kind: 'none', target };
	}
</script>

{#if os === 'linux'}
	<SegmentedControl
		label="Processor"
		options={linuxTargets}
		bind:value={() => (linuxChoice.kind === 'chosen' ? linuxChoice.target : null), chooseLinux}
	/>
{/if}

{#if choice.kind === 'none'}
	<p class="hint">Choose the machine's processor to see its download.</p>
{:else}
	{@const download = downloadFor(choice.target)}
	{#if download.kind === 'ready'}
		<div class="step">
			<a
				class="download"
				href={resolve('/agent/v1/releases/[version]/[target]', {
					version: download.version,
					target: download.target
				})}
				download
			>
				<IconDownload size={18} /> Download agent
			</a>
			<p class="hint">
				Version {download.version} for {download.target} · {formatBytes(download.size)}
			</p>
		</div>
		<div class="step">
			<p class="label">SHA-256 (check the downloaded file against it)</p>
			<CopyField value={download.sha256} label="SHA-256" />
		</div>
	{:else}
		<div class="step">
			<p class="missing">This server has no agent build for {download.target} yet.</p>
			{#if devServer}
				<p class="hint">
					Run <code>npm run agent:release-local</code> to build one for this computer.
				</p>
			{/if}
		</div>
	{/if}
{/if}

<style>
	.step {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-2);
	}

	.download {
		justify-self: start;
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		min-height: 40px;
		padding: var(--space-2) var(--space-4);
		border-radius: var(--radius-pill);
		background: var(--brand);
		color: var(--brand-contrast);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
		text-decoration: none;
	}

	.download:hover {
		background: var(--brand-hover);
	}

	.label {
		color: var(--muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
	}

	.hint {
		color: var(--muted);
		font-size: var(--text-xs);
	}

	.missing {
		color: var(--warning);
		font-size: var(--text-sm);
	}

	code {
		font-family: var(--font-mono);
	}
</style>

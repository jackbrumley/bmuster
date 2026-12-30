<script lang="ts">
	import { IconChevronRight } from '@tabler/icons-svelte-runes';
	import { manualInstallCommand, type AgentDownload } from '#lib/domain/machines/agent-release.ts';
	import type { ServedPin } from '#lib/domain/settings/local-tls.ts';
	import CopyField from '#lib/ui/copy-field.svelte';
	import AgentFile from './agent-file.svelte';

	/**
	 * When the one-line command fails or cannot be used (SPEC-INSTALL-OPTIONS M1–M3): download the
	 * agent and run one command beside it. For locked-down or older Windows, no curl, offline
	 * networks, or an admin who wants to check the file first.
	 */
	let {
		os,
		origin,
		code,
		downloads,
		devServer,
		pin
	}: {
		os: 'linux' | 'windows';
		origin: string;
		/** The page's single-use join code. */
		code: string;
		downloads: AgentDownload[];
		devServer: boolean;
		/** The certificate pin the command carries in local network mode. */
		pin: ServedPin;
	} = $props();
</script>

<details class="manual">
	<summary>
		<IconChevronRight size={18} />
		If the command does not work: download the agent file
	</summary>

	<div class="body">
		<p class="hint">
			Download the agent, copy it to the machine, and run one command beside it. The join code is
			the same.
		</p>
		<AgentFile {os} {downloads} {devServer} />
		<div class="step">
			<p class="label">
				{os === 'windows'
					? 'Then, in Command Prompt or PowerShell as administrator, in the folder with the file'
					: 'Then, in a terminal, in the folder with the file'}
			</p>
			<CopyField
				value={manualInstallCommand(os, origin, code, pin)}
				label="manual install command"
			/>
			{#if os === 'windows'}
				<p class="hint">
					It says each step as it goes, and why if it stops. If it ends without a word, this Windows
					is older than BMuster supports.
				</p>
			{/if}
		</div>
	</div>
</details>

<style>
	.manual {
		border-top: 1px solid var(--border);
		padding-top: var(--space-4);
	}

	summary {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		min-height: 40px;
		color: var(--text-soft);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		list-style: none;
		cursor: pointer;
	}

	summary::-webkit-details-marker {
		display: none;
	}

	summary :global(svg) {
		transition: transform 150ms ease;
	}

	.manual[open] summary :global(svg) {
		transform: rotate(90deg);
	}

	.body {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-4);
		padding-top: var(--space-4);
	}

	.step {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-2);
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
</style>

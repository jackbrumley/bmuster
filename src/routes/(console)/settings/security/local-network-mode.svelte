<script lang="ts">
	import { IconRefresh } from '@tabler/icons-svelte-runes';
	import { SETTING_DEFINITIONS } from '#lib/domain/settings/settings-definitions.ts';
	import { localModeAdvice, type Arrival } from '#lib/domain/settings/hosting.ts';
	import {
		localModeMachineNotes,
		type MachineAddress
	} from '#lib/domain/machines/machine-address.ts';
	import type { LocalTlsStatus } from '#lib/domain/settings/local-tls.ts';
	import Button from '#lib/ui/button.svelte';
	import Checkbox from '#lib/ui/checkbox.svelte';
	import { confirmAction } from '#lib/ui/confirm-action.svelte.ts';
	import CopyField from '#lib/ui/copy-field.svelte';
	import Modal from '#lib/ui/modal.svelte';
	import SegmentedControl from '#lib/ui/segmented-control.svelte';

	/**
	 * Local network mode (SPEC-INSTALL-OPTIONS L1, L2, L7). Turning it on asks
	 * the admin to read what it means and tick "I understand"; turning it off
	 * says what to change on the proxy, or that this address stops working, and
	 * needs a tick too (SPEC-ADMIN-GUIDANCE AG1). `save` sends the change and refreshes the page; the change
	 * applies when BMuster restarts. `renew` makes a new certificate.
	 */
	let {
		localTls,
		arrival,
		here,
		machines,
		save,
		renew
	}: {
		localTls: LocalTlsStatus;
		/** How this admin reached the server, for what the change means to them. */
		arrival: Arrival;
		/** The address in this admin's browser, and the ones machines use (SPEC-ADMIN-SAFETY part 9). */
		here: string;
		machines: MachineAddress[];
		save: (on: boolean) => Promise<void>;
		renew: () => Promise<void>;
	} = $props();

	const definition = SETTING_DEFINITIONS.localNetworkMode;
	const ON_OFF = [
		{ value: 'on', label: 'On' },
		{ value: 'off', label: 'Off' }
	] as const;

	let asking = $state<'on' | 'off' | null>(null);
	let understood = $state(false);
	let mustTick = $state(false);

	const advice = $derived([
		...localModeAdvice(asking === 'on', arrival),
		...localModeMachineNotes(asking === 'on', arrival, here, machines)
	]);
	const tick = $derived(
		arrival.kind === 'proxy'
			? 'I know what to change on the proxy'
			: asking === 'on'
				? 'I understand'
				: 'I have a reverse proxy ready'
	);

	function pick(picked: 'on' | 'off'): void {
		if ((picked === 'on') === localTls.on) {
			return;
		}
		understood = false;
		mustTick = false;
		asking = picked;
	}

	async function change(): Promise<void> {
		const on = asking === 'on';
		if (!understood) {
			mustTick = true;
			return;
		}
		asking = null;
		await save(on);
	}

	async function askRenew(): Promise<void> {
		const yes = await confirmAction({
			title: 'Make a new certificate?',
			message:
				'BMuster makes a new certificate for its current names and addresses and serves it after the next restart. Connected agents learn its pin now; browsers warn once more. Machines that are offline until after the restart must be enrolled again.',
			confirmLabel: 'Make a new certificate'
		});
		if (yes) {
			await renew();
		}
	}
</script>

<div class="setting">
	<div class="text">
		<h3>{definition.label}</h3>
		<p>{definition.description}</p>
	</div>
	<SegmentedControl
		label={definition.label}
		options={ON_OFF}
		bind:value={() => (localTls.on ? 'on' : 'off'), pick}
	/>

	{#if localTls.restartNeeded}
		<p class="restart" role="status">Restart BMuster to apply.</p>
	{/if}

	{#if localTls.on && localTls.served.kind === 'pin'}
		<div class="certificate">
			<p class="label">Certificate pin (agents and install commands use it)</p>
			<CopyField value={localTls.served.pin} label="certificate pin" />
			<p class="label">SHA-256 fingerprint (as browsers show it)</p>
			<code class="fingerprint">{localTls.served.fingerprint}</code>
		</div>
	{/if}
	{#if localTls.on}
		<div>
			<Button
				variant="secondary"
				size="compact"
				type="button"
				onclick={() => {
					void askRenew();
				}}
			>
				<IconRefresh size={18} /> Make a new certificate
			</Button>
		</div>
	{/if}
</div>

<Modal
	open={asking !== null}
	title={asking === 'on' ? 'Turn on local network mode?' : 'Turn off local network mode?'}
	onclose={() => {
		asking = null;
	}}
>
	<ul class="points">
		{#if asking === 'on'}
			<li>BMuster serves HTTPS itself, with a certificate it makes. No reverse proxy is needed.</li>
			<li>
				Browsers warn about that certificate the first time. Check its fingerprint, then accept it.
			</li>
			<li>
				Use this only on a network you control. Never expose this server to the internet in this
				mode.
			</li>
			<li>
				Agents trust only this server's certificate: install commands carry its pin, and agents
				refuse anything else.
			</li>
		{:else}
			<li>
				BMuster serves plain http again, for a reverse proxy with a publicly trusted certificate in
				front. Connected agents are told to expect that certificate.
			</li>
		{/if}
		{#each advice as point (point)}
			<li>{point}</li>
		{/each}
	</ul>
	<p class="note">It takes effect when BMuster restarts.</p>
	<Checkbox
		label={tick}
		error={mustTick ? `Tick “${tick}” to turn it ${asking === 'on' ? 'on' : 'off'}.` : undefined}
		bind:checked={understood}
	/>
	{#snippet footer()}
		<Button
			variant="secondary"
			size="compact"
			type="button"
			onclick={() => {
				asking = null;
			}}
		>
			Cancel
		</Button>
		<Button
			variant="primary"
			size="compact"
			type="button"
			onclick={() => {
				void change();
			}}
		>
			{asking === 'on' ? 'Turn on' : 'Turn off'}
		</Button>
	{/snippet}
</Modal>

<style>
	/* Fills its settings row, which owns the padding. */
	.setting {
		display: grid;
		flex: 1;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-3);
		min-width: 0;
	}

	h3 {
		font-size: var(--text-base);
		font-weight: var(--weight-semibold);
	}

	.text p,
	.note {
		color: var(--muted);
		font-size: var(--text-sm);
	}

	.restart {
		color: var(--warning);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}

	.certificate {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-2);
	}

	.label {
		color: var(--muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
	}

	.fingerprint {
		font-family: var(--font-mono);
		font-size: var(--text-xs);
		overflow-wrap: anywhere;
	}

	.points {
		display: grid;
		gap: var(--space-2);
		margin: 0;
		padding-left: var(--space-5);
		color: var(--text-soft);
		font-size: var(--text-sm);
	}
</style>

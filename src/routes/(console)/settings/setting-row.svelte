<script lang="ts">
	import {
		SETTING_DEFINITIONS,
		type SettingView
	} from '#lib/domain/settings/settings-definitions.ts';
	import ListRow from '#lib/ui/list-row.svelte';
	import SegmentedControl from '#lib/ui/segmented-control.svelte';
	import { saveSetting } from './save-setting.ts';
	import SettingText from './setting-text.svelte';

	/**
	 * One server setting in a ListCard, on General and Security (SPEC-SIGN-IN S16): it saves when
	 * changed. Local network mode has a row of its own (security/local-network-mode.svelte).
	 */
	let { setting }: { setting: SettingView } = $props();

	const ON_OFF: { value: 'on' | 'off'; label: string }[] = [
		{ value: 'on', label: 'On' },
		{ value: 'off', label: 'Off' }
	];

	const definition = $derived(SETTING_DEFINITIONS[setting.key]);
	const saved = $derived(`“${definition.label}” is saved.`);
	const options = $derived.by((): readonly { value: string; label: string }[] => {
		switch (definition.control.kind) {
			case 'switch':
			case 'local-network-mode':
				return ON_OFF;
			case 'choice':
				return definition.control.options;
			case 'text':
				return [];
		}
	});

	const shown = $derived(
		typeof setting.value === 'boolean' ? (setting.value ? 'on' : 'off') : setting.value
	);

	async function change(picked: string): Promise<void> {
		const value = definition.control.kind === 'switch' ? picked === 'on' : picked;
		if (value !== setting.value) {
			await saveSetting(setting.key, value, saved);
		}
	}
</script>

<ListRow action={{ kind: 'static' }} align="start" dimmed={false}>
	{#if definition.control.kind === 'text'}
		<SettingText
			label={definition.label}
			description={definition.description}
			lines={definition.control.lines}
			value={String(setting.value)}
			save={(text: string) => saveSetting(setting.key, text, saved)}
		/>
	{:else}
		<div class="setting">
			<div class="text">
				<h3>{definition.label}</h3>
				<p>{definition.description}</p>
			</div>
			<SegmentedControl
				label={definition.label}
				{options}
				bind:value={() => shown, (picked: string) => void change(picked)}
			/>
		</div>
	{/if}
</ListRow>

<style>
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

	.text p {
		color: var(--muted);
		font-size: var(--text-sm);
	}
</style>

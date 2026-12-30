<script lang="ts">
	import { newestCopyIso } from '#lib/domain/settings/backup-health.ts';
	import { RECOVERY_ANCHOR } from '#lib/domain/settings/recovery.ts';
	import {
		SETTING_DEFINITIONS,
		SETTING_SECTIONS,
		type SettingView
	} from '#lib/domain/settings/settings-definitions.ts';
	import ListCard from '#lib/ui/list-card.svelte';
	import PageHeader from '#lib/ui/page-header.svelte';
	import RecoveryPanel from './recovery-panel.svelte';
	import SettingRow from './setting-row.svelte';
	import SettingsTabs from './settings-tabs.svelte';
	import type { PageProps } from './$types';

	/**
	 * Settings → General (SPEC-SIGN-IN S16): each one saves when changed, and is audited. The
	 * security settings are on a tab of their own (SPEC-SECURITY-TAB ST1).
	 */
	let { data }: PageProps = $props();

	const sections = $derived(
		SETTING_SECTIONS.filter((section) => section.id !== 'security').map((section) => ({
			...section,
			settings: data.settings.filter(
				(setting) => SETTING_DEFINITIONS[setting.key].section === section.id
			)
		}))
	);
</script>

<PageHeader
	title="Settings"
	summary="How this server behaves. Every change is in Activity."
	actions={undefined}
/>

<SettingsTabs />

{#snippet settingRow(setting: SettingView)}
	<SettingRow {setting} />
{/snippet}

{#each sections as section (section.id)}
	<ListCard
		heading={section.title}
		actions={undefined}
		label={section.title}
		items={section.settings}
		key={(setting: SettingView) => setting.key}
		row={settingRow}
		empty="No settings here."
	/>
{/each}

<div id={RECOVERY_ANCHOR}>
	<RecoveryPanel facts={data.recovery} newestCopyIso={newestCopyIso(data.backups)} />
</div>

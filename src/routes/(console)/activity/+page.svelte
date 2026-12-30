<script lang="ts">
	import { ServerClock } from '#lib/runes/server-clock.svelte.ts';
	import { resolve } from '$app/paths';
	import {
		IconAdjustments,
		IconAlertTriangle,
		IconArrowsExchange,
		IconBell,
		IconBookmark,
		IconBug,
		IconCertificate,
		IconChartDonut,
		IconClipboard,
		IconCloudDownload,
		IconDeviceDesktopMinus,
		IconDeviceDesktopPlus,
		IconDevices,
		IconDownload,
		IconEdit,
		IconFileText,
		IconFiles,
		IconFolderPlus,
		IconHandStop,
		IconKey,
		IconLink,
		IconLinkOff,
		IconLock,
		IconLogin2,
		IconLogout,
		IconMail,
		IconMailOff,
		IconMessage,
		IconNoteOff,
		IconPhone,
		IconPhoneOff,
		IconPin,
		IconPlug,
		IconPlugConnected,
		IconPlugConnectedX,
		IconRefresh,
		IconRobot,
		IconRocket,
		IconShieldLock,
		IconShieldX,
		IconTerminal2,
		IconTrash,
		IconUpload,
		IconUser,
		IconUsersGroup,
		IconWifi,
		IconWifiOff
	} from '@tabler/icons-svelte-runes';
	import {
		activityLabel,
		type ActivityEntry,
		type AuditKind
	} from '#lib/domain/activity/activity.ts';
	import { activitySentence } from '#lib/domain/activity/local-page-activity.ts';
	import ListCard from '#lib/ui/list-card.svelte';
	import ListRow from '#lib/ui/list-row.svelte';
	import ExportButton from '#lib/ui/export-button.svelte';
	import PageHeader from '#lib/ui/page-header.svelte';
	import { formatRelative } from '#lib/utils/format.ts';
	import type { PageProps } from './$types';

	/**
	 * The audit log (SPEC-SIGN-IN S13), newest first. Members see only entries
	 * about machines they can see (SPEC-ACCESS A6).
	 */
	let { data }: PageProps = $props();
	const clock = new ServerClock(() => data.now);

	/** Everything the person may read, with local times in this browser's time zone (X7). */
	const exportHref = $derived(
		`${resolve('/api/exports/activity')}?${new URLSearchParams({
			timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
		}).toString()}`
	);

	/** A local page event that reached the server this much later happened while it was away. */
	const REPORTED_LATE_MS = 2 * 60_000;

	function iconFor(kind: AuditKind): typeof IconUser {
		switch (kind) {
			case 'setup':
			case 'from-newer-version':
				return IconRocket;
			case 'sign-in':
			case 'new-device':
				return IconLogin2;
			case 'sign-in-failed':
			case 'address-always-blocked':
			case 'account-paused':
			case 'risky-action-noticed':
			case 'risky-action-held':
			case 'risky-action-denied':
			case 'risky-action-expired':
				return IconShieldX;
			case 'address-always-allowed':
			case 'address-rule-removed':
			case 'address-unblocked':
			case 'account-resumed':
			case 'risky-action-approved':
			case 'risk-rule-changed':
				return IconShieldLock;
			case 'sign-out':
				return IconLogout;
			case 'user-added':
			case 'user-details-changed':
			case 'user-role-changed':
			case 'user-disabled':
			case 'user-enabled':
				return IconUser;
			case 'user-password-set':
				return IconKey;
			case 'provider-added':
			case 'provider-changed':
			case 'provider-deleted':
				return IconShieldLock;
			case 'provider-linked':
				return IconLink;
			case 'provider-link-refused':
				return IconShieldX;
			case 'server-update-checked':
			case 'server-update-requested':
			case 'setting-changed':
				return IconAdjustments;
			case 'local-certificate-renewed':
				return IconCertificate;
			case 'machine-enrolled':
				return IconDeviceDesktopPlus;
			case 'machine-removed':
				return IconDeviceDesktopMinus;
			case 'machine-renamed':
			case 'machine-description-changed':
				return IconEdit;
			case 'machine-note-deleted':
				return IconNoteOff;
			case 'machine-reinstalled':
				return IconRefresh;
			case 'machine-moved':
				return IconArrowsExchange;
			case 'machine-uninstalled':
			case 'machine-removed-at-machine':
				return IconDeviceDesktopMinus;
			case 'local-code-viewed':
				return IconKey;
			case 'local-signed-in':
				return IconLogin2;
			case 'local-signed-out':
			case 'local-session-expired':
				return IconLogout;
			case 'local-wrong-code':
			case 'local-locked-out':
				return IconShieldX;
			case 'local-restarted':
				return IconRefresh;
			case 'local-connection-tested':
				return IconPlugConnected;
			case 'local-move-started':
			case 'local-move-finished':
			case 'local-move-failed':
			case 'local-leaving':
				return IconArrowsExchange;
			case 'local-uninstalled':
				return IconTrash;
			case 'local-events-dropped':
				return IconAlertTriangle;
			case 'user-group-added':
			case 'user-group-changed':
			case 'user-group-deleted':
			case 'user-group-member-added':
			case 'user-group-member-removed':
				return IconUsersGroup;
			case 'machine-group-added':
			case 'machine-group-changed':
			case 'machine-group-deleted':
			case 'machine-group-member-added':
			case 'machine-group-member-removed':
				return IconDevices;
			case 'access-rule-added':
			case 'access-rule-changed':
			case 'access-rule-deleted':
				return IconLock;
			case 'session-opened':
			case 'session-ended':
				return IconTerminal2;
			case 'session-disconnected-at-machine':
				return IconPlugConnectedX;
			case 'desktop-clipboard':
				return IconClipboard;
			case 'desktop-files':
				return IconFiles;
			case 'machine-message-sent':
				return IconMessage;
			case 'email-sent':
			case 'invitation-created':
			case 'invitation-accepted':
				return IconMail;
			case 'email-failed':
				return IconMailOff;
			case 'password-reset-requested':
			case 'password-reset':
				return IconKey;
			case 'notification-rule-added':
			case 'notification-rule-changed':
			case 'notification-rule-deleted':
				return IconBell;
			case 'agent-updated':
			case 'agent-update-requested':
			case 'agent-rollout-resumed':
				return IconCloudDownload;
			case 'agent-update-rolled-back':
			case 'agent-update-refused':
			case 'agent-rollout-paused':
				return IconAlertTriangle;
			case 'agent-pinned':
			case 'agent-unpinned':
				return IconPin;
			case 'agent-logs-viewed':
			case 'server-logs-viewed':
			case 'agent-sessions-viewed':
				return IconFileText;
			case 'agent-verbose-started':
			case 'agent-verbose-stopped':
			case 'agent-checks-requested':
				return IconBug;
			case 'diagnostics-token-created':
			case 'diagnostics-token-revoked':
			case 'diagnostics-token-used':
				return IconKey;
			case 'list-exported':
				return IconDownload;
			case 'file-downloaded':
				return IconDownload;
			case 'file-uploaded':
				return IconUpload;
			case 'files-deleted':
				return IconTrash;
			case 'file-renamed':
				return IconEdit;
			case 'folder-created':
				return IconFolderPlus;
			case 'storage-rescan-requested':
				return IconChartDonut;
			case 'storage-cleanup-started':
			case 'storage-cleanup':
				return IconTrash;
			case 'machine-offline':
				return IconWifiOff;
			case 'machine-online':
				return IconWifi;
			case 'support-code-started':
			case 'support-code-entered':
				return IconPhone;
			case 'support-code-cancelled':
				return IconPhoneOff;
			case 'support-code-scam-stop':
				return IconShieldX;
			case 'machine-power-policy-changed':
				return IconPlug;
			case 'share-link-created':
			case 'share-link-opened':
				return IconLink;
			case 'share-link-ended':
			case 'share-link-expired':
				return IconLinkOff;
			case 'password-confirmed':
				return IconKey;
			case 'command-run-started':
			case 'command-run-machine':
			case 'command-run-cancelled':
			case 'command-run-ended':
				return IconTerminal2;
			case 'mcp-client-allowed':
				return IconPlugConnected;
			case 'mcp-client-refused':
			case 'mcp-grant-ended':
			case 'mcp-refresh-refused':
				return IconPlugConnectedX;
			case 'mcp-kill-switch':
				return IconHandStop;
			case 'mcp-tool-called':
			case 'command-run-requested':
			case 'storage-cleanup-requested':
				return IconRobot;
			case 'command-run-denied':
			case 'command-run-expired':
			case 'storage-cleanup-denied':
			case 'storage-cleanup-expired':
			case 'storage-cleanup-withdrawn':
				return IconHandStop;
			case 'saved-command-created':
			case 'saved-command-changed':
			case 'saved-command-deleted':
				return IconBookmark;
			case 'two-factor-turned-on':
			case 'two-factor-turned-off':
			case 'two-factor-reset':
			case 'code-confirmed':
				return IconShieldLock;
			case 'recovery-code-used':
			case 'recovery-codes-replaced':
				return IconKey;
		}
	}
</script>

<PageHeader
	title="Activity"
	summary={data.user.role === 'admin'
		? 'Sign-ins, machines joining and leaving, and changes to people, groups, access rules, providers and settings.'
		: 'What has happened on the machines you can see.'}
>
	{#snippet actions()}
		<ExportButton href={exportHref} />
	{/snippet}
</PageHeader>

{#snippet entryRow(entry: ActivityEntry)}
	{@const Icon = iconFor(entry.kind)}
	{@const sentence = activitySentence(entry)}
	<ListRow action={{ kind: 'static' }} align="start" dimmed={false}>
		<span
			class="icon"
			class:refused={entry.kind === 'sign-in-failed'}
			class:warning={sentence.kind !== 'standard' && sentence.warning}
		>
			<Icon size={20} stroke={1.75} />
		</span>
		<div class="body">
			{#if sentence.kind === 'local'}
				<p class="what">{sentence.text}</p>
				{#if Date.parse(sentence.sentIso) - Date.parse(entry.atIso) > REPORTED_LATE_MS}
					<p class="detail">
						Reported by the agent {formatRelative(sentence.sentIso, clock.now)}, after it was
						offline
					</p>
				{/if}
			{:else if sentence.kind === 'machine'}
				<p class="what">{sentence.text}</p>
			{:else}
				<p class="what">
					<strong>{entry.actor.kind === 'user' ? entry.actor.name : 'System'}</strong>
					{activityLabel(entry.kind).toLowerCase()} ·
					<span class="target">{entry.target}</span>
				</p>
				{#if entry.detail.length > 0}
					<p class="detail">
						{entry.detail.map((item) => `${item.label}: ${item.value}`).join(' · ')}
					</p>
				{/if}
			{/if}
		</div>
		<time datetime={entry.atIso}>{formatRelative(entry.atIso, clock.now)}</time>
	</ListRow>
{/snippet}

<ListCard
	heading={undefined}
	actions={undefined}
	label="Activity, newest first"
	items={data.entries}
	key={(entry: ActivityEntry) => entry.id}
	row={entryRow}
	empty="Nothing yet."
/>

<style>
	.icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 36px;
		height: 36px;
		flex-shrink: 0;
		border-radius: var(--radius-round);
		background: var(--surface-muted);
		color: var(--text-soft);
	}

	.icon.refused {
		background: var(--danger-bg);
		color: var(--danger);
	}

	.icon.warning {
		background: var(--warning-bg);
		color: var(--warning);
	}

	.body {
		flex: 1;
		min-width: 0;
	}

	.what {
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}

	.target {
		color: var(--brand);
		font-weight: var(--weight-medium);
	}

	.detail {
		color: var(--muted);
		font-size: var(--text-xs);
		overflow-wrap: anywhere;
	}

	time {
		flex-shrink: 0;
		color: var(--muted);
		font-size: var(--text-xs);
		white-space: nowrap;
	}
</style>

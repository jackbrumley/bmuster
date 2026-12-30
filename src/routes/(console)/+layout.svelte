<script lang="ts">
	import BackupNotice from '#lib/shell/backup-notice.svelte';
	import ProxyNotice from '#lib/shell/proxy-notice.svelte';
	import RestartNotice from '#lib/shell/restart-notice.svelte';
	import SecurityAlertsNotice from '#lib/shell/security-alerts-notice.svelte';
	import ServerUpdateNotice from '#lib/shell/server-update-notice.svelte';
	import ShellFrame from '#lib/shell/shell-frame.svelte';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();
</script>

<ShellFrame
	user={data.user}
	localNetworkMode={data.localNetworkMode}
	runCommands={data.runCommands}
	assistant={data.assistant}
	approvals={data.approvals}
>
	<SecurityAlertsNotice alerts={data.securityAlerts} />
	<RestartNotice hosting={data.hosting} />
	<BackupNotice health={data.backups} />
	<ProxyNotice unknown={data.unknownProxy} />
	<ServerUpdateNotice initial={data.serverUpdate} />
	{@render children()}
</ShellFrame>

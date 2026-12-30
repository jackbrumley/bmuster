<script lang="ts">
	import { ServerClock } from '#lib/runes/server-clock.svelte.ts';
	import PageHeader from '#lib/ui/page-header.svelte';
	import SettingsTabs from '../settings-tabs.svelte';
	import EmailServerForm from './email-server-form.svelte';
	import RecentEmails from './recent-emails.svelte';
	import TestEmail from './test-email.svelte';
	import type { PageProps } from './$types';

	/** Settings → Email (SPEC-EMAIL E1–E3, E8). */
	let { data }: PageProps = $props();
	const clock = new ServerClock(() => data.now);
</script>

<PageHeader
	title="Settings"
	summary="How this server behaves. Every change is in Activity."
	actions={undefined}
/>

<SettingsTabs />

<EmailServerForm
	settings={data.settings}
	readiness={data.readiness}
	delivery={data.delivery}
	machines={data.machines}
/>

<TestEmail defaultTo={data.me.email} />

<RecentEmails emails={data.recent} now={clock.now} />

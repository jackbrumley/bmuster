<script lang="ts">
	import { ServerClock } from '#lib/runes/server-clock.svelte.ts';
	import { refreshAll } from '$app/navigation';
	import { page } from '$app/state';
	import { IconKey } from '@tabler/icons-svelte-runes';
	import {
		SECURITY_SECTIONS,
		type SecuritySection
	} from '#lib/domain/security/security-sections.ts';
	import { securityStatus } from '#lib/domain/security/security-status.ts';
	import type { SettingView } from '#lib/domain/settings/settings-definitions.ts';
	import { TRUSTED_PROXIES_ANCHOR } from '#lib/domain/settings/trusted-proxies.ts';
	import { renewCertificateReplySchema } from '#lib/schemas/settings/settings.ts';
	import ListCard from '#lib/ui/list-card.svelte';
	import ListRow from '#lib/ui/list-row.svelte';
	import PageHeader from '#lib/ui/page-header.svelte';
	import Panel from '#lib/ui/panel.svelte';
	import { showToast } from '#lib/ui/toast.svelte.ts';
	import { apiRequest } from '#lib/utils/api-client.ts';
	import { saveSetting } from '../save-setting.ts';
	import SettingRow from '../setting-row.svelte';
	import SettingsTabs from '../settings-tabs.svelte';
	import AddressBlocking from './address-blocking.svelte';
	import AlwaysOn from './always-on.svelte';
	import IdentityProviders from './identity-providers.svelte';
	import LocalNetworkMode from './local-network-mode.svelte';
	import LogForwardingPanel from './log-forwarding-panel.svelte';
	import RiskRules from './risk-rules.svelte';
	import SectionLinks from './section-links.svelte';
	import SecurityStatus from './security-status.svelte';
	import TrustedProxies from './trusted-proxies.svelte';
	import type { PageProps } from './$types';

	/** Settings → Security (SPEC-SECURITY-TAB). Every change asks who you are, and alerts admins. */
	let { data }: PageProps = $props();
	const clock = new ServerClock(() => data.now);

	const status = $derived(
		securityStatus({ ...data.facts, unknownProxy: data.unknownProxy, backups: data.backups })
	);

	const settingsIn = (section: SecuritySection): SettingView[] =>
		data.settings.filter((setting) => section.settings.includes(setting.key));

	async function renewCertificate(): Promise<void> {
		const result = await apiRequest({
			method: 'POST',
			url: '/api/local-certificate',
			body: {},
			reply: renewCertificateReplySchema
		});
		showToast(
			result.ok ? 'New certificate made. Restart BMuster to apply.' : result.message,
			result.ok ? 'success' : 'error'
		);
		await refreshAll();
	}
</script>

<PageHeader
	title="Settings"
	summary="How this server is protected. Every change is in Activity."
	actions={undefined}
/>

<SettingsTabs />

<SectionLinks />

{#snippet settingRow(setting: SettingView)}
	{#if setting.key === 'localNetworkMode'}
		<ListRow action={{ kind: 'static' }} align="start" dimmed={false}>
			<LocalNetworkMode
				localTls={data.localTls}
				arrival={data.hosting?.arrival ?? { kind: 'direct', host: page.url.host }}
				here={page.url.host}
				machines={data.machines}
				save={async (on: boolean) => {
					await saveSetting(
						setting.key,
						on,
						`Local network mode is ${on ? 'on' : 'off'}. Restart BMuster to apply.`
					);
				}}
				renew={renewCertificate}
			/>
		</ListRow>
	{:else}
		<SettingRow {setting} />
	{/if}
{/snippet}

{#each SECURITY_SECTIONS as section (section.id)}
	<div class="section" id={section.id}>
		{#if section.settings.length > 0}
			<ListCard
				heading={section.title}
				actions={undefined}
				label={section.title}
				items={settingsIn(section)}
				key={(setting: SettingView) => setting.key}
				row={settingRow}
				empty="No settings here."
			/>
		{/if}
		{#if section.id === 'status'}
			<SecurityStatus items={status} />
		{:else if section.id === 'sign-in'}
			<IdentityProviders providers={data.providers} onlyWayIn={data.onlyWayIn} />
			<Panel heading="Password sign-in" actions={undefined} tone="normal" padding="normal">
				<p class="note">
					<IconKey size={18} />
					Admins can always sign in with a password, so a broken provider never locks you out. Other people
					use a password only if an admin gives them one.
				</p>
			</Panel>
		{:else if section.id === 'network'}
			<div class="anchor" id={TRUSTED_PROXIES_ANCHOR}>
				<TrustedProxies proxies={data.proxies} />
			</div>
		{:else if section.id === 'alerts'}
			<LogForwardingPanel forwarding={data.forwarding} />
		{:else if section.id === 'address-blocking'}
			<AddressBlocking activity={data.addresses} now={clock.now} />
		{:else if section.id === 'risky-actions'}
			<RiskRules view={data.riskRules} now={clock.now} />
		{:else}
			<AlwaysOn />
		{/if}
	</div>
{/each}

<style>
	.section {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--gap-section);
	}

	/* A link to a part leaves a little room above it, clear of a phone's status bar. */
	.section,
	.anchor {
		scroll-margin-top: calc(var(--safe-top) + var(--space-4));
	}

	.note {
		display: flex;
		gap: var(--space-3);
		color: var(--text-soft);
		font-size: var(--text-sm);
	}
</style>

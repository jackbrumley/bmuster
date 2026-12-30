<script lang="ts">
	import { refreshAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { IconAlertTriangle, IconCircleCheck, IconSend } from '@tabler/icons-svelte-runes';
	import {
		LOG_FORWARDING_LABEL,
		USUAL_LOG_PORT,
		type LogForwardingView,
		type LogTransport
	} from '#lib/domain/security/log-forwarding.ts';
	import {
		logForwardingReplySchema,
		logForwardingRequestSchema,
		logForwardingTestReplySchema,
		type LogForwardingTestResult
	} from '#lib/schemas/security/log-forwarding.ts';
	import Button from '#lib/ui/button.svelte';
	import Notice from '#lib/ui/notice.svelte';
	import Panel from '#lib/ui/panel.svelte';
	import SegmentedControl from '#lib/ui/segmented-control.svelte';
	import TextField from '#lib/ui/text-field.svelte';
	import { showToast } from '#lib/ui/toast.svelte.ts';
	import { apiRequest } from '#lib/utils/api-client.ts';

	/**
	 * Log forwarding (SPEC-SECURITY-TAB 7): where Activity is sent as syslog, how the last try
	 * went, and a test message. Saved together with one button, checked with the server's own
	 * schema first; the server asks who is there each time.
	 */
	let { forwarding }: { forwarding: LogForwardingView } = $props();

	/** What the admin has changed since the last save; everything else shows the saved value. */
	type Edits = {
		enabled?: boolean;
		host?: string;
		port?: string;
		transport?: LogTransport;
		caPem?: string;
	};

	let edits = $state<Edits>({});
	let errors = $state<Partial<Record<string, string>>>({});
	let busy = $state<'no' | 'saving' | 'testing'>('no');
	let tested = $state<{ kind: 'none' } | LogForwardingTestResult>({ kind: 'none' });

	const enabled = $derived(edits.enabled ?? forwarding.enabled);
	const host = $derived(edits.host ?? forwarding.host);
	const port = $derived(edits.port ?? String(forwarding.port));
	const transport = $derived(edits.transport ?? forwarding.transport);
	const caPem = $derived(edits.caPem ?? forwarding.caPem ?? '');

	const changed = $derived(
		enabled !== forwarding.enabled ||
			host !== forwarding.host ||
			port !== String(forwarding.port) ||
			transport !== forwarding.transport ||
			caPem !== (forwarding.caPem ?? '')
	);

	const ON_OFF: { value: 'on' | 'off'; label: string }[] = [
		{ value: 'on', label: 'On' },
		{ value: 'off', label: 'Off' }
	];

	const TRANSPORTS: { value: LogTransport; label: string }[] = [
		{ value: 'tls', label: 'TLS (encrypted)' },
		{ value: 'tcp', label: 'TCP' },
		{ value: 'udp', label: 'UDP' }
	];

	const lastSent = $derived(
		forwarding.lastSentAtIso === null
			? 'Nothing sent yet.'
			: `Last sent ${new Date(forwarding.lastSentAtIso).toLocaleString()}.`
	);

	const status = $derived.by(() => {
		if (!forwarding.enabled) {
			return { tone: 'muted', text: 'Off. Nothing is forwarded.' };
		}
		if (forwarding.lastError !== null) {
			return {
				tone: 'warning',
				text: `On, but not getting through: ${forwarding.lastError} Entries wait here and are sent when it works again. ${lastSent}`
			};
		}
		return {
			tone: forwarding.lastSentAtIso === null ? 'muted' : 'success',
			text: `On. ${lastSent}`
		};
	});

	/** The usual port follows the transport, unless someone typed another. */
	function pickTransport(picked: LogTransport): void {
		if (port === String(USUAL_LOG_PORT[transport])) {
			edits.port = String(USUAL_LOG_PORT[picked]);
		}
		edits.transport = picked;
	}

	async function save(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (busy !== 'no') {
			return;
		}
		const parsed = logForwardingRequestSchema.safeParse({
			enabled,
			host,
			port: Number(port.trim() === '' ? Number.NaN : port),
			transport,
			caPem
		});
		if (!parsed.success) {
			errors = Object.fromEntries(
				parsed.error.issues.map((issue) => [String(issue.path[0]), issue.message])
			);
			return;
		}
		errors = {};
		busy = 'saving';
		const result = await apiRequest({
			method: 'PUT',
			url: resolve('/api/settings/log-forwarding'),
			body: parsed.data,
			reply: logForwardingReplySchema
		});
		if (result.ok) {
			await refreshAll();
			edits = {};
			tested = { kind: 'none' };
			showToast('Log forwarding is saved.', 'success');
		} else {
			showToast(result.message, 'error');
		}
		busy = 'no';
	}

	async function test(): Promise<void> {
		busy = 'testing';
		tested = { kind: 'none' };
		const reply = await apiRequest({
			method: 'POST',
			url: resolve('/api/settings/log-forwarding/test'),
			body: {},
			reply: logForwardingTestReplySchema
		});
		tested = reply.ok ? reply.data.result : { kind: 'failed', error: reply.message };
		busy = 'no';
	}
</script>

<Panel heading={LOG_FORWARDING_LABEL} actions={undefined} tone="normal" padding="normal">
	<p class="intro">
		Sends every Activity entry to your log server as syslog (RFC 5424, JSON), so a copy is kept
		where someone who gets into this server cannot change it.
	</p>
	<p class="status {status.tone}" role="status">{status.text}</p>

	<form onsubmit={save}>
		<div class="field">
			<SegmentedControl
				label="Forward Activity"
				options={ON_OFF}
				bind:value={
					() => (enabled ? 'on' : 'off'),
					(picked: 'on' | 'off' | null) => {
						edits.enabled = picked === 'on';
					}
				}
			/>
			<p class="hint">
				Starts with what happens from then on. Turned off and on again, it carries on from where it
				stopped.
			</p>
		</div>

		<div class="grid">
			<TextField
				label="Log server"
				name="host"
				type="text"
				autocomplete="off"
				autocapitalize="off"
				required={false}
				error={errors['host']}
				bind:value={
					() => host,
					(typed: string) => {
						edits.host = typed;
					}
				}
			/>
			<TextField
				label="Port"
				name="port"
				type="text"
				autocomplete="off"
				autocapitalize="off"
				required={true}
				error={errors['port']}
				bind:value={
					() => port,
					(typed: string) => {
						edits.port = typed;
					}
				}
			/>
		</div>

		<div class="field">
			<SegmentedControl
				label="Send over"
				options={TRANSPORTS}
				bind:value={
					() => transport,
					(picked: LogTransport | null) => {
						if (picked !== null) {
							pickTransport(picked);
						}
					}
				}
			/>
			<p class="hint">
				Syslog has no receipts: entries on their way when a connection breaks can be lost, or arrive
				twice.
			</p>
		</div>

		{#if transport !== 'tls'}
			<Notice tone="warning" title="{transport.toUpperCase()} is not encrypted">
				<p>
					Anyone on the way can read the names, email addresses, IP addresses and machine names in
					each entry, and can change them.
					{#if transport === 'udp'}
						UDP can also lose any entry without anyone noticing, and long entries lose their detail.
					{/if}
					Use TLS if your log server can.
				</p>
			</Notice>
		{:else}
			<div class="field">
				<TextField
					label="Your own authority’s certificate"
					name="caPem"
					type="code"
					autocomplete="off"
					autocapitalize="off"
					required={false}
					error={errors['caPem']}
					bind:value={
						() => caPem,
						(typed: string) => {
							edits.caPem = typed;
						}
					}
				/>
				<p class="hint">
					Leave empty when a public authority issued the log server’s certificate. Otherwise paste
					your authority’s certificate in PEM form; then only that one is trusted. The certificate
					and its name are always checked.
				</p>
			</div>
		{/if}

		<div class="actions">
			<Button
				variant="secondary"
				size="compact"
				type="button"
				onclick={changed || forwarding.host === '' || busy !== 'no' ? undefined : () => void test()}
			>
				<IconSend size={18} />
				{busy === 'testing' ? 'Sending…' : 'Send a test message'}
			</Button>
			<Button variant="primary" size="compact" type="submit" onclick={undefined}>
				{busy === 'saving' ? 'Saving…' : 'Save'}
			</Button>
		</div>
		{#if changed}
			<p class="hint">The test uses the saved settings, so save your changes first.</p>
		{/if}
	</form>

	{#if tested.kind === 'sent'}
		<p class="result ok" role="status">
			<IconCircleCheck size={18} />
			<span>
				<strong>Sent.</strong>
				{forwarding.transport === 'udp'
					? 'UDP does not say whether it arrived, so look for it on the log server.'
					: 'The log server took the connection. Look for “A test message from BMuster” there.'}
			</span>
		</p>
	{:else if tested.kind === 'failed'}
		<p class="result failed" role="alert">
			<IconAlertTriangle size={18} />
			<span><strong>Not sent.</strong> {tested.error}</span>
		</p>
	{/if}
</Panel>

<style>
	.intro {
		color: var(--text-soft);
		font-size: var(--text-sm);
	}

	form {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-4);
	}

	.field {
		display: grid;
		gap: var(--space-1);
		min-width: 0;
	}

	.grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-4);
	}

	@media (min-width: 900px) {
		.grid {
			grid-template-columns: minmax(0, 3fr) minmax(0, 1fr);
		}
	}

	.hint {
		color: var(--muted);
		font-size: var(--text-xs);
	}

	.actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: var(--space-2);
	}

	.status,
	.result {
		padding: var(--space-2) var(--space-3);
		border-radius: var(--radius-control);
		font-size: var(--text-sm);
		overflow-wrap: anywhere;
	}

	.result {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
	}

	.muted {
		background: var(--surface-muted);
		color: var(--text-soft);
	}

	.warning {
		background: var(--warning-bg);
		color: var(--warning);
	}

	.success,
	.ok {
		background: var(--success-bg);
		color: var(--success);
	}

	.failed {
		background: var(--danger-bg);
		color: var(--danger);
	}
</style>

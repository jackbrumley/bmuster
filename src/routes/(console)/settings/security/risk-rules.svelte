<script lang="ts">
	import { refreshAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import {
		addRiskRuleSchema,
		riskRulesViewSchema,
		type RiskRulesView
	} from '#lib/schemas/risk/risk-rules.ts';
	import Button from '#lib/ui/button.svelte';
	import { confirmAction } from '#lib/ui/confirm-action.svelte.ts';
	import ListCard from '#lib/ui/list-card.svelte';
	import ListRow from '#lib/ui/list-row.svelte';
	import Panel from '#lib/ui/panel.svelte';
	import SegmentedControl from '#lib/ui/segmented-control.svelte';
	import TextField from '#lib/ui/text-field.svelte';
	import { showToast } from '#lib/ui/toast.svelte.ts';
	import { apiRequest } from '#lib/utils/api-client.ts';
	import { formatRelative } from '#lib/utils/format.ts';

	/**
	 * The risky-action rules, what they noticed, and the saved commands they leave alone
	 * (SPEC-RISKY-ACTIONS RA12). The server asks who you are for each change, and tells every admin.
	 */
	let { view, now }: { view: RiskRulesView; now: number } = $props();

	type Rule = RiskRulesView['rules'][number];
	type Event = RiskRulesView['recent'][number];
	type Command = RiskRulesView['commands'][number];

	const LEVELS: { value: Rule['level']; label: string }[] = [
		{ value: 'hold', label: 'Hold' },
		{ value: 'watch', label: 'Watch' },
		{ value: 'off', label: 'Off' }
	];

	let name = $state('');
	let phrase = $state('');
	let errors = $state<{ name: string | undefined; phrase: string | undefined }>({
		name: undefined,
		phrase: undefined
	});
	let busy = $state(false);

	const rulesUrl = resolve('/api/settings/risk-rules');

	async function send(
		method: 'POST' | 'PUT' | 'DELETE',
		url: string,
		body: object,
		done: string
	): Promise<boolean> {
		busy = true;
		const result = await apiRequest({ method, url, body, reply: riskRulesViewSchema });
		busy = false;
		showToast(result.ok ? done : result.message, result.ok ? 'success' : 'error');
		// Also after a refusal: what this page shows was out of date.
		await refreshAll();
		return result.ok;
	}

	async function add(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (busy) {
			return;
		}
		const parsed = addRiskRuleSchema.safeParse({ name, phrase });
		const problemWith = (field: string): string | undefined =>
			parsed.error?.issues.find((issue) => issue.path[0] === field)?.message;
		errors = { name: problemWith('name'), phrase: problemWith('phrase') };
		if (parsed.success && (await send('POST', rulesUrl, parsed.data, 'The rule is added.'))) {
			name = '';
			phrase = '';
		}
	}

	async function setLevel(rule: Rule, level: Rule['level']): Promise<void> {
		if (busy || level === rule.level) {
			return;
		}
		const yes =
			level !== 'off' ||
			(await confirmAction({
				title: `Turn off “${rule.name}”?`,
				message: 'BMuster then neither holds nor records these actions. Every admin is told.',
				confirmLabel: 'Turn it off'
			}));
		if (yes) {
			await send('PUT', rulesUrl, { id: rule.id, level }, `“${rule.name}” is saved.`);
		}
	}

	async function remove(rule: Rule): Promise<void> {
		const yes = await confirmAction({
			title: `Remove “${rule.name}”?`,
			message: 'Actions with this phrase are then not looked for. Every admin is told.',
			confirmLabel: 'Remove rule'
		});
		if (yes) {
			await send('DELETE', rulesUrl, { id: rule.id }, 'The rule is removed.');
		}
	}

	function allow(command: Command, allowed: boolean): void {
		void send(
			'PUT',
			resolve('/api/settings/risk-rules/allowed'),
			{ savedCommandId: command.id, version: command.version, allowed },
			allowed ? `“${command.name}” is always allowed.` : `“${command.name}” is checked again.`
		);
	}

	function outcomeText(event: Event): string {
		switch (event.outcome) {
			case 'watched':
				return 'Recorded only';
			case 'held':
				return 'Waiting for an admin';
			case 'approved':
				return 'Approved';
			case 'denied':
				return 'Denied';
			case 'expired':
				return 'Nobody approved it';
			case 'cancelled':
				return 'Cancelled';
		}
	}

	function wayText(event: Event): string {
		switch (event.way) {
			case 'command':
				return 'a command';
			case 'assistant':
				return 'an AI assistant';
			case 'file':
				return 'Files';
			case 'terminal':
				return 'a terminal';
		}
	}
</script>

{#snippet ruleRow(rule: Rule)}
	<ListRow action={{ kind: 'static' }} align="start" dimmed={rule.level === 'off'}>
		<div class="rule">
			<div class="body">
				<h3>{rule.name}</h3>
				<p>
					{#if rule.added}Has the phrase <code>{rule.detail}</code>{:else}{rule.detail}{/if}
				</p>
				<p>
					{rule.matches === 0
						? 'No matches in 30 days'
						: `${String(rule.matches)} ${rule.matches === 1 ? 'match' : 'matches'} in 30 days`}
				</p>
			</div>
			<div class="controls">
				<SegmentedControl
					label="What “{rule.name}” does"
					options={LEVELS}
					bind:value={
						() => rule.level, (level: Rule['level'] | null) => void setLevel(rule, level ?? 'hold')
					}
				/>
				{#if rule.added}
					<Button
						variant="danger"
						size="compact"
						type="button"
						onclick={busy ? undefined : () => void remove(rule)}>Remove</Button
					>
				{/if}
			</div>
		</div>
	</ListRow>
{/snippet}

{#snippet eventRow(event: Event)}
	<ListRow action={{ kind: 'static' }} align="start" dimmed={false}>
		<div class="body">
			<h3>{event.rule}</h3>
			<p>{event.person} · {event.machine} · through {wayText(event)}</p>
			<p>{outcomeText(event)} · {formatRelative(event.atIso, now)}</p>
		</div>
	</ListRow>
{/snippet}

{#snippet commandRow(command: Command)}
	<ListRow action={{ kind: 'static' }} align="center" dimmed={false}>
		<div class="body">
			<h3>{command.name}</h3>
			<p>Version {command.version} · {command.allowed ? 'Always allowed' : 'Checked'}</p>
		</div>
		<Button
			variant="secondary"
			size="compact"
			type="button"
			onclick={busy
				? undefined
				: () => {
						allow(command, !command.allowed);
					}}>{command.allowed ? 'Check it again' : 'Always allow'}</Button
		>
	</ListRow>
{/snippet}

<ListCard
	heading="Rules"
	actions={undefined}
	label="Rules"
	items={view.rules}
	key={(rule: Rule) => rule.id}
	row={ruleRow}
	empty="No rules."
/>

<Panel heading="Add a rule" actions={undefined} tone="normal" padding="normal">
	<form onsubmit={add}>
		<TextField
			label="Name"
			name="rule-name"
			type="text"
			autocomplete="off"
			autocapitalize="sentences"
			required={false}
			error={errors.name}
			bind:value={name}
		/>
		<TextField
			label="Phrase to look for"
			name="rule-phrase"
			type="text"
			autocomplete="off"
			autocapitalize="off"
			required={false}
			error={errors.phrase}
			bind:value={phrase}
		/>
		<p class="hint">
			Matches any command, typed line or file path that has this text, in capitals or not.
		</p>
		<div class="actions">
			<Button variant="secondary" size="compact" type="submit" onclick={undefined}>Add rule</Button>
		</div>
	</form>
</Panel>

<ListCard
	heading="Noticed in the last 30 days"
	actions={undefined}
	label="Noticed in the last 30 days"
	items={view.recent}
	key={(event: Event) => event.id}
	row={eventRow}
	empty="No rule has matched."
/>

<ListCard
	heading="Saved commands"
	actions={undefined}
	label="Saved commands"
	items={view.commands}
	key={(command: Command) => command.id}
	row={commandRow}
	empty="There are no saved commands."
/>
<p class="hint">
	Always allow a saved command you have read, and the rules leave it alone. Any edit to it ends
	that.
</p>

<style>
	.rule,
	form {
		display: grid;
		flex: 1;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-3);
		min-width: 0;
	}

	.body {
		display: grid;
		flex: 1;
		gap: var(--space-1);
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.controls {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
	}

	h3 {
		font-size: var(--text-base);
		font-weight: var(--weight-semibold);
	}

	p {
		color: var(--muted);
		font-size: var(--text-sm);
	}

	.hint {
		font-size: var(--text-xs);
	}

	code {
		font-family: var(--font-mono);
		overflow-wrap: anywhere;
	}

	.actions {
		display: flex;
		justify-content: flex-end;
	}
</style>

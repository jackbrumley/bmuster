<script lang="ts">
	import { ServerClock } from '#lib/runes/server-clock.svelte.ts';
	import { recheckAsk } from '#lib/domain/auth/sign-in-check.ts';
	import { refreshAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { IconAlertTriangle, IconRobot, IconUser } from '@tabler/icons-svelte-runes';
	import {
		ASSISTANT_RUN_LIMITS,
		commandPieces,
		hasBidiControls,
		markedCount,
		type ApprovalMachine,
		type ApprovalView
	} from '#lib/domain/commands/assistant-runs.ts';
	import { COMMAND_LIMITS, commandShellLabel } from '#lib/domain/commands/commands.ts';
	import { commandWarnings } from '#lib/domain/risk/command-hints.ts';
	import { decidedReplySchema } from '#lib/schemas/commands/approvals.ts';
	import { commandScriptSchema } from '#lib/schemas/commands/commands.ts';
	import Button from '#lib/ui/button.svelte';
	import ChipGroup from '#lib/ui/chip-group.svelte';
	import { confirmWithChecks } from '#lib/ui/confirm-action.svelte.ts';
	import LoadingVeil from '#lib/ui/loading-veil.svelte';
	import Notice from '#lib/ui/notice.svelte';
	import OsIcon from '#lib/ui/os-icon.svelte';
	import Panel from '#lib/ui/panel.svelte';
	import SavedRunTag from '#lib/ui/saved-run-tag.svelte';
	import TextField from '#lib/ui/text-field.svelte';
	import { showToast } from '#lib/ui/toast.svelte.ts';
	import { apiRequest } from '#lib/utils/api-client.ts';

	/**
	 * An AI assistant's request, or a command a risky-action rule holds, as the person who decides it reads it (SPEC-MCP 11.1, M25): the
	 * machines and shell in a band above the command, who asked and through which assistant, the
	 * assistant's reason as its own words, and the exact command in full with every invisible or
	 * unusual character made visible. Approve stays disabled for 2 s after the card appears or
	 * changes, so it is read before it is pressed. Approve, Edit and Deny sit in a bar fixed to
	 * the bottom of the screen.
	 */
	let { view, now }: { view: ApprovalView; now: number } = $props();

	type Mode = 'read' | 'edit' | 'deny';

	let mode = $state<Mode>('read');
	let draft = $state('');
	let limit = $state('');
	let note = $state('');
	let error = $state<string | undefined>(undefined);
	let busy = $state(false);
	let armed = $state(false);
	const clock = new ServerClock(() => now, 1000);

	const shown = $derived(mode === 'edit' ? draft : view.command);
	const shownLimit = $derived(mode === 'edit' ? Number(limit) : view.timeoutMs);
	const pieces = $derived(commandPieces(shown));
	const marked = $derived(markedCount(pieces));
	const warnings = $derived(commandWarnings(shown, view.osFamily));
	const lines = $derived(shown.split('\n').length);
	const characters = $derived(Array.from(shown).length);
	const runsAs = $derived(view.osFamily === 'windows' ? 'SYSTEM' : 'root');
	const count = $derived(view.machines.length);
	/** The names, or how many when the names would push the command off the screen; the list has them all. */
	const heading = $derived(
		count > COMMAND_LIMITS.typedCountAbove
			? `${String(count)} machines`
			: view.machines.map((machine) => machine.name).join(', ')
	);

	/** What would run; Approve is re-armed whenever it changes (M25). */
	const armKey = $derived(`${String(shownLimit)} ${shown}`);

	$effect(() => {
		const key = armKey;
		armed = false;
		const timer = setTimeout(() => {
			armed = armKey === key;
		}, ASSISTANT_RUN_LIMITS.approveDelayMs);
		return () => {
			clearTimeout(timer);
		};
	});

	const remaining = $derived(Math.max(0, Date.parse(view.expiresIso) - clock.now));
	const remainingText = $derived(
		remaining === 0
			? 'Expired'
			: `Expires in ${String(Math.floor(remaining / 60_000))}:${String(Math.floor((remaining % 60_000) / 1000)).padStart(2, '0')}`
	);

	const LIMITS = [10_000, 30_000, 60_000, 120_000, 300_000, 600_000];
	const limitOptions = $derived(
		[...new Set([...LIMITS, view.timeoutMs])]
			.sort((a, b) => a - b)
			.map((ms) => ({ value: String(ms), label: limitText(ms), count: undefined }))
	);

	function limitText(ms: number): string {
		return ms < 60_000
			? `${String(ms / 1000)} s`
			: ms === 60_000
				? '60 s'
				: `${String(ms / 60_000)} min`;
	}

	function planText(plan: ApprovalMachine['plan']): string {
		switch (plan) {
			case 'runs':
				return 'Online';
			case 'offline':
				return 'Not online now';
			case 'agent-too-old':
				return 'Agent too old: skipped';
		}
	}

	function startEdit(): void {
		draft = view.command;
		limit = String(view.timeoutMs);
		error = undefined;
		mode = 'edit';
	}

	const edited = $derived(
		mode === 'edit' && (draft !== view.command || shownLimit !== view.timeoutMs)
	);

	async function approve(): Promise<void> {
		const parsed = commandScriptSchema.safeParse({
			osFamily: view.osFamily,
			shell: view.shell,
			command: shown
		});
		if (!parsed.success) {
			error = parsed.error.issues[0]?.message;
			return;
		}
		if (hasBidiControls(shown)) {
			error = 'The command has text-direction control characters. Remove them.';
			return;
		}
		if (view.decide.kind !== 'yes') {
			return;
		}
		// A short, plain confirmation: the full command is already on the card above it.
		const names = view.machines.map((machine) => machine.name);
		const where =
			names.length <= 3
				? names.join(', ')
				: `${names.slice(0, 3).join(', ')} and ${String(names.length - 3)} more`;
		const answer = await confirmWithChecks({
			title: `Run on ${String(count)} ${count === 1 ? 'machine' : 'machines'}?`,
			message: `${edited ? 'Your edited command' : 'The command shown'} runs on ${where} as ${runsAs}, with a time limit of ${limitText(shownLimit)}.`,
			confirmLabel: 'Approve and run',
			typedCount: count > COMMAND_LIMITS.typedCountAbove ? count : null,
			recheck: recheckAsk(view.decide.signIn)
		});
		if (answer.kind === 'no') {
			return;
		}
		busy = true;
		const result = await apiRequest({
			method: 'POST',
			url: resolve('/api/commands/runs/[id=uuid]/approve', { id: view.runId }),
			body: {
				command: shown,
				timeoutMs: shownLimit,
				confirmCount: count,
				recheck: answer.recheck
			},
			reply: decidedReplySchema
		});
		busy = false;
		showToast(
			result.ok ? 'Approved. It is running now.' : result.message,
			result.ok ? 'success' : 'error'
		);
		await refreshAll();
	}

	async function deny(): Promise<void> {
		busy = true;
		const result = await apiRequest({
			method: 'POST',
			url: resolve('/api/commands/runs/[id=uuid]/deny', { id: view.runId }),
			body: { note: note.trim() },
			reply: decidedReplySchema
		});
		busy = false;
		showToast(
			result.ok
				? `Denied. Nothing ran; ${view.assistant === null ? view.requestedBy : 'the assistant'} is told.`
				: result.message,
			result.ok ? 'success' : 'error'
		);
		await refreshAll();
	}

	const canApprove = $derived(
		view.decide.kind === 'yes' && view.decide.signIn.kind !== 'sign-in-again' && remaining > 0
	);
</script>

<LoadingVeil active={busy} title="Sending your decision" detail={undefined}>
	<div class="card">
		<Panel heading={undefined} actions={undefined} tone="normal" padding="normal">
			<div class="band">
				<h2 class="machines">{heading}</h2>
				<ul class="machine-list" aria-label="Machines">
					{#each view.machines as machine (machine.id)}
						<li class="machine">
							<OsIcon family={view.osFamily} size={16} />
							<span class="name">{machine.name}</span>
							<span class="plan" class:quiet={machine.plan !== 'runs'}
								>{planText(machine.plan)}</span
							>
						</li>
					{/each}
				</ul>
				<p class="facts">
					<span class="chip">{commandShellLabel(view.shell)}</span>
					<span class="chip">time limit {limitText(shownLimit)}</span>
					<span class="chip strong">Runs as {runsAs}</span>
				</p>
			</div>
			<p class="who">
				{#if view.assistant === null}
					<IconUser size={16} stroke={1.75} />
					<span>{view.requestedBy}</span>
				{:else}
					<IconRobot size={16} stroke={1.75} />
					<span
						>{view.requestedBy} via {view.assistant} ({view.verified
							? 'verified'
							: 'unverified'})</span
					>
				{/if}
			</p>
			<p class="meta">
				Asked {new Date(view.requestedIso).toLocaleString('en-AU')} · {remainingText}
			</p>
			<SavedRunTag mark={view.saved} />
			{#if view.reason !== ''}
				<figure class="reason">
					<figcaption>{view.assistant} says:</figcaption>
					<blockquote>{view.reason}</blockquote>
				</figure>
			{/if}
		</Panel>

		{#if view.held !== null}
			<Notice tone="warning" title="Held by the rule “{view.held.name}”">
				<p>
					{view.held.reason} Approve it only if you know why {view.requestedBy} needs it. Ask them if
					you are not sure: someone else may be using their account.
				</p>
			</Notice>
		{/if}

		<Panel heading="The command" actions={undefined} tone="normal" padding="normal">
			<div class="command-block">
				<pre
					class="command"
					data-testid="command">{#each pieces as piece, index (index)}{#if piece.kind === 'text'}{piece.text}{:else if piece.kind === 'marker'}<span
								class="marker">{piece.label}</span
							>{:else}<mark class="unusual" title={piece.label}>{piece.text}</mark
							>{/if}{/each}</pre>
				<p class="meta">
					{lines}
					{lines === 1 ? 'line' : 'lines'} · {characters.toLocaleString('en-AU')} characters
				</p>
				{#if marked > 0}
					<Notice tone="warning" title="{marked} hidden or unusual characters are marked">
						<p>They are shown in boxes or highlighted. Approve only if you expected them.</p>
					</Notice>
				{/if}
				{#if warnings.length > 0}
					<ul class="warnings" aria-label="Things to check">
						{#each warnings as warning (warning)}
							<li><IconAlertTriangle size={16} stroke={1.75} /> {warning}</li>
						{/each}
					</ul>
				{/if}
				{#if mode === 'edit' && edited}
					<details class="asked">
						<summary>What the assistant asked for</summary>
						<pre class="command" data-testid="asked-command">{view.command}</pre>
						<p class="meta">Time limit {limitText(view.timeoutMs)}</p>
					</details>
				{/if}
				{#if mode === 'edit'}
					<TextField
						label="Command to approve"
						name="command"
						type="code"
						autocomplete="off"
						autocapitalize="off"
						required={true}
						{error}
						bind:value={draft}
					/>
					<ChipGroup label="Time limit" options={limitOptions} bind:value={limit} />
				{/if}
				{#if mode === 'deny'}
					<TextField
						label="Note for {view.assistant === null
							? view.requestedBy
							: 'the assistant'} (optional)"
						name="note"
						type="multiline"
						autocomplete="off"
						autocapitalize="sentences"
						required={false}
						error={undefined}
						bind:value={note}
					/>
				{/if}
			</div>
		</Panel>

		{#if view.decide.kind === 'no'}
			<Notice tone="info" title="You cannot approve this">
				<p>{view.decide.why}</p>
			</Notice>
		{:else if view.decide.signIn.kind === 'sign-in-again'}
			<Notice tone="info" title="Sign in again to approve">
				<p>
					You signed in more than 10 minutes ago through a provider. Sign out and in again, then
					approve it.
				</p>
			</Notice>
		{/if}

		<div class="room" aria-hidden="true"></div>
		<div class="bar" role="group" aria-label="Decide">
			{#if mode === 'deny'}
				<Button variant="secondary" size="compact" type="button" onclick={() => (mode = 'read')}
					>Back</Button
				>
				<Button variant="danger" size="compact" type="button" onclick={() => void deny()}
					>Deny request</Button
				>
			{:else if mode === 'edit'}
				<Button variant="secondary" size="compact" type="button" onclick={() => (mode = 'read')}
					>Cancel edit</Button
				>
				{#if canApprove}
					<Button
						variant="primary"
						size="compact"
						type="button"
						onclick={armed ? () => void approve() : undefined}>Approve edited</Button
					>
				{/if}
			{:else}
				<Button variant="danger" size="compact" type="button" onclick={() => (mode = 'deny')}
					>Deny</Button
				>
				<span class="right">
					{#if canApprove && view.saved.kind === 'none' && view.held === null}
						<Button variant="secondary" size="compact" type="button" onclick={startEdit}
							>Edit</Button
						>
					{/if}
					{#if canApprove}
						<Button
							variant="primary"
							size="compact"
							type="button"
							onclick={armed ? () => void approve() : undefined}>Approve</Button
						>
					{/if}
				</span>
			{/if}
		</div>
	</div>
</LoadingVeil>

<style>
	.card,
	.band,
	.command-block {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-3);
	}

	.card {
		gap: var(--gap-section);
	}

	.machines {
		font-size: var(--text-xl);
		font-weight: var(--weight-bold);
		overflow-wrap: anywhere;
	}

	.machine-list {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2) var(--space-4);
	}

	.machine {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		min-width: 0;
		font-size: var(--text-sm);
	}

	.name {
		font-weight: var(--weight-semibold);
		overflow-wrap: anywhere;
	}

	.plan {
		color: var(--success);
		font-size: var(--text-xs);
	}

	.plan.quiet {
		color: var(--muted);
	}

	.facts {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-2);
	}

	.chip {
		padding: var(--space-0-5) var(--space-2);
		border-radius: var(--radius-pill);
		background: var(--surface-muted);
		font-size: var(--text-xs);
		font-weight: var(--weight-medium);
	}

	.chip.strong {
		background: var(--warning-bg);
		color: var(--warning);
	}

	.who {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		margin-top: var(--space-3);
		font-weight: var(--weight-semibold);
		overflow-wrap: anywhere;
	}

	.meta {
		color: var(--muted);
		font-size: var(--text-xs);
		overflow-wrap: anywhere;
	}

	.asked summary {
		cursor: pointer;
		font-size: var(--text-sm);
		color: var(--muted);
	}

	.asked .command {
		margin-top: var(--space-2);
	}

	.reason {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: var(--space-1);
		margin: var(--space-3) 0 0;
	}

	figcaption {
		overflow-wrap: anywhere;
		color: var(--text-soft);
		font-size: var(--text-sm);
		font-weight: var(--weight-semibold);
	}

	blockquote {
		margin: 0;
		padding: var(--space-2) var(--space-3);
		border-left: 2px solid var(--border);
		color: var(--text-soft);
		font-style: italic;
		overflow-wrap: anywhere;
	}

	.command {
		margin: 0;
		padding: var(--space-3);
		border-radius: var(--radius-inner);
		background: var(--surface-muted);
		font-family: var(--font-mono);
		font-size: var(--text-sm);
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}

	.marker {
		margin: 0 var(--space-0-5);
		padding: 0 var(--space-1);
		border: 1px solid var(--warning);
		border-radius: var(--radius-inner);
		color: var(--warning);
		font-family: var(--font-body);
		font-size: var(--text-xs);
	}

	.unusual {
		background: var(--warning-bg);
		color: var(--warning);
		text-decoration: underline wavy;
	}

	.warnings {
		display: grid;
		gap: var(--space-1);
		color: var(--warning);
		font-size: var(--text-sm);
	}

	.warnings li {
		display: flex;
		align-items: flex-start;
		gap: var(--space-2);
	}

	.room {
		height: 72px;
	}

	.bar {
		position: fixed;
		right: calc(var(--page-gutter) + var(--safe-right));
		bottom: calc(var(--tabbar-height) + var(--space-3) + var(--safe-bottom));
		left: calc(var(--page-gutter) + var(--safe-left));
		z-index: 20;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-3);
		border: 1px solid var(--border);
		border-radius: var(--radius-pill);
		background: var(--surface-overlay);
		box-shadow: var(--shadow-bar);
	}

	.right {
		display: flex;
		gap: var(--space-2);
		margin-left: auto;
	}

	@media (min-width: 900px) {
		.bar {
			bottom: calc(var(--space-4) + var(--safe-bottom));
			left: calc(var(--sidebar-width) + var(--page-gutter) + var(--safe-left));
		}
	}
</style>

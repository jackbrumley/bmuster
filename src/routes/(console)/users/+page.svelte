<script lang="ts">
	import { ServerClock } from '#lib/runes/server-clock.svelte.ts';
	import { resolve } from '$app/paths';
	import { refreshAll } from '$app/navigation';
	import { IconKey, IconPlus, IconShieldCheck, IconShieldLock } from '@tabler/icons-svelte-runes';
	import Button from '#lib/ui/button.svelte';
	import ListCard from '#lib/ui/list-card.svelte';
	import ListRow from '#lib/ui/list-row.svelte';
	import Modal from '#lib/ui/modal.svelte';
	import ExportButton from '#lib/ui/export-button.svelte';
	import PageHeader from '#lib/ui/page-header.svelte';
	import { confirmAction } from '#lib/ui/confirm-action.svelte.ts';
	import { showToast } from '#lib/ui/toast.svelte.ts';
	import { formatRelative } from '#lib/utils/format.ts';
	import {
		canInvite,
		roleLabel,
		signInSummary,
		type ConsoleRole,
		type UserView
	} from '#lib/domain/users/user.ts';
	import GroupPicker from './group-picker.svelte';
	import UserForm from './user-form.svelte';
	import { resetReplySchema } from '#lib/schemas/auth/two-factor.ts';
	import { apiRequest } from '#lib/utils/api-client.ts';
	import {
		addUser,
		sendInvitation,
		setPassword,
		setUserGroups,
		updateUser,
		type SignInChange
	} from './user-requests.ts';
	import SignInChangeField from './sign-in-change.svelte';
	import InvitationLink from './invitation-link.svelte';
	import ResumeAccount from './resume-account.svelte';
	import OwnPassword from './own-password.svelte';
	import SignInChoice from './sign-in-choice.svelte';
	import type { InvitationLinkDialog, Invitation } from '#lib/domain/users/invitation.ts';
	import type { PageProps } from './$types';

	/** People who can sign in (SPEC-SIGN-IN S12): list → view → edit. */
	let { data }: PageProps = $props();
	const clock = new ServerClock(() => data.now);

	type Panel =
		| { kind: 'closed' }
		| { kind: 'view'; id: string }
		| { kind: 'edit'; id: string }
		| { kind: 'add' };

	let panel = $state<Panel>({ kind: 'closed' });
	let busy = $state(false);
	let problem = $state<string | undefined>(undefined);

	let name = $state('');
	let email = $state('');
	let role = $state<ConsoleRole>('member');
	let password = $state('');
	/** The password to be replaced, for one's own. */
	let currentPassword = $state('');
	let signIn = $state<'invite' | 'password' | 'provider'>('invite');
	let link = $state<InvitationLinkDialog>({ kind: 'closed' });
	let groupIds = $state<string[]>([]);
	/** How a member, or oneself, will sign in from now on (SPEC-ADMIN-SAFETY part 12). */
	let signInChange = $state<SignInChange>('keep');

	const selectedId = $derived(
		panel.kind === 'view' || panel.kind === 'edit' ? panel.id : undefined
	);
	const selected = $derived(data.users.find((user) => user.id === selectedId));

	function close(): void {
		panel = { kind: 'closed' };
		problem = undefined;
		password = '';
		currentPassword = '';
	}

	function openAdd(): void {
		name = '';
		email = '';
		role = 'member';
		password = '';
		signIn = 'invite';
		groupIds = [];
		problem = undefined;
		panel = { kind: 'add' };
	}

	/** The user groups someone is in, by name. */
	function groupsOf(userId: string): { id: string; name: string }[] {
		return data.userGroups.filter((group) => group.memberIds.includes(userId));
	}

	function statusText(user: UserView): string {
		switch (user.status.kind) {
			case 'active':
				return 'Can sign in';
			case 'disabled':
				return 'Disabled';
			case 'paused':
				return 'Paused: can do nothing until an admin lets it work again';
		}
	}

	function openEdit(user: UserView): void {
		groupIds = groupsOf(user.id).map((group) => group.id);
		name = user.name;
		email = user.email;
		role = user.role;
		close();
		signInChange = 'keep';
		panel = { kind: 'edit', id: user.id };
	}

	async function saveAdd(): Promise<void> {
		busy = true;
		const result = await addUser({
			name,
			email,
			role,
			signIn: signIn === 'password' ? { kind: 'password', value: password } : { kind: signIn },
			userGroupIds: groupIds
		});
		busy = false;
		if (!result.ok) {
			problem = result.message;
			return;
		}
		close();
		told(result.data.user.name, result.data.invitation);
		if (!result.data.seesMachines) {
			showToast(
				`${result.data.user.name} can now sign in, but sees no machines until you add them to a group.`,
				'success'
			);
		}
		await refreshAll();
	}

	/** Says how the person hears about their account (SPEC-EMAIL E5). */
	function told(who: string, invitation: Invitation): void {
		switch (invitation.kind) {
			case 'none':
				showToast(`${who} can now sign in.`, 'success');
				return;
			case 'emailed':
				showToast(`Invitation emailed to ${invitation.to}.`, 'success');
				return;
			case 'link':
			case 'emailed-and-link':
				link = {
					kind: 'open',
					name: who,
					url: invitation.url,
					expiresIso: invitation.expiresIso,
					emailedTo: invitation.kind === 'emailed-and-link' ? invitation.to : null
				};
		}
	}

	async function invite(user: UserView): Promise<void> {
		const result = await sendInvitation(user.id);
		if (!result.ok) {
			showToast(result.message, 'error');
			return;
		}
		close();
		told(user.name, result.data);
	}

	/** SPEC-ADMIN-SAFETY part 6: nobody drops their own admin role by a slip. */
	function leaveAdmin(): Promise<boolean> {
		return confirmAction({
			title: 'Remove your own admin role?',
			message:
				'You lose access to Settings and Users as soon as you save. Only another admin can give it back.',
			confirmLabel: 'Remove my admin role'
		});
	}

	/** SPEC-ADMIN-SAFETY part 12: says what goes before a password does. */
	function dropPassword(user: UserView): Promise<boolean> {
		const own = user.id === data.me;
		return confirmAction({
			title: own ? 'Remove your own password?' : `Remove ${user.name}'s password?`,
			message: own
				? 'You sign in through your provider only, and are signed out on every other browser and device.'
				: 'They sign in through a provider only, and are signed out everywhere now.',
			confirmLabel: 'Remove password'
		});
	}

	/** Sends only what changed, one step at a time; stops at the first refusal. */
	async function saveEdit(user: UserView): Promise<void> {
		if (user.id === data.me && user.role === 'admin' && role !== 'admin' && !(await leaveAdmin())) {
			return;
		}
		if (signInChange === 'provider' && !(await dropPassword(user))) {
			return;
		}
		if (signInChange === 'password' && password === '') {
			problem = 'Type the new password.';
			return;
		}
		busy = true;
		const steps: (() => Promise<{ ok: true } | { ok: false; message: string }>)[] = [];
		if (name.trim() !== user.name || email.trim().toLowerCase() !== user.email) {
			steps.push(() => updateUser(user.id, { action: 'set-details', name, email }));
		}
		if (role !== user.role) {
			steps.push(() => updateUser(user.id, { action: 'set-role', role }));
		}
		if (signInChange === 'provider') {
			steps.push(() => updateUser(user.id, { action: 'use-provider-only' }));
		} else if (password !== '') {
			steps.push(() => setPassword(user, data.me, password, currentPassword));
		}
		const before = groupsOf(user.id).map((group) => group.id);
		if (before.length !== groupIds.length || before.some((id) => !groupIds.includes(id))) {
			steps.push(() => setUserGroups(user.id, groupIds));
		}
		for (const step of steps) {
			const result = await step();
			if (!result.ok) {
				busy = false;
				problem = result.message;
				await refreshAll();
				return;
			}
		}
		// Last, because the link is shown once everything else is saved.
		const invited = signInChange === 'invite' ? await sendInvitation(user.id) : undefined;
		busy = false;
		if (invited?.ok === false) {
			problem = invited.message;
			await refreshAll();
			return;
		}
		showToast('Saved.', 'success');
		close();
		if (invited === undefined) {
			panel = { kind: 'view', id: user.id };
		} else {
			told(user.name, invited.data);
		}
		await refreshAll();
	}

	async function disable(user: UserView): Promise<void> {
		const yes = await confirmAction({
			title: `Disable ${user.name}?`,
			message:
				'They are signed out everywhere at once and cannot sign in until you enable them again.',
			confirmLabel: 'Disable'
		});
		if (!yes) {
			return;
		}
		const result = await updateUser(user.id, { action: 'disable' });
		showToast(
			result.ok ? `${user.name} is disabled.` : result.message,
			result.ok ? 'success' : 'error'
		);
		await refreshAll();
	}

	/** SPEC-TWO-FACTOR 2.8: another person's two-factor goes; they set it up again if required. */
	async function resetTwoFactor(user: UserView): Promise<void> {
		const yes = await confirmAction({
			title: `Reset ${user.name}'s two-factor sign-in?`,
			message:
				'Their authenticator app and recovery codes stop working. They sign in without a code, and set two-factor up again if this server requires it.',
			confirmLabel: 'Reset two-factor'
		});
		if (!yes) {
			return;
		}
		const result = await apiRequest({
			method: 'DELETE',
			url: resolve('/api/users/[id=uuid]/two-factor', { id: user.id }),
			body: undefined,
			reply: resetReplySchema
		});
		showToast(
			result.ok ? `${user.name}'s two-factor sign-in is reset.` : result.message,
			result.ok ? 'success' : 'error'
		);
		await refreshAll();
	}

	async function enable(user: UserView): Promise<void> {
		const result = await updateUser(user.id, { action: 'enable' });
		showToast(
			result.ok ? `${user.name} can sign in again.` : result.message,
			result.ok ? 'success' : 'error'
		);
		await refreshAll();
	}
</script>

<PageHeader title="Users" summary="People who can sign in to this console.">
	{#snippet actions()}
		<ExportButton href={resolve('/api/exports/users')} />
		<Button variant="primary" size="compact" type="button" onclick={openAdd}>
			<IconPlus size={18} /> Add user
		</Button>
	{/snippet}
</PageHeader>

{#snippet userRow(user: UserView)}
	<ListRow
		action={{ kind: 'button', onclick: () => (panel = { kind: 'view', id: user.id }) }}
		align="start"
		dimmed={user.status.kind === 'disabled'}
	>
		<span class="avatar">{user.name.slice(0, 1)}</span>
		<span class="body">
			<span class="name">
				{user.name}
				{#if user.role === 'admin'}
					<span class="badge"><IconShieldCheck size={14} /> Admin</span>
				{/if}
				{#if user.status.kind === 'disabled'}
					<span class="badge off">Disabled</span>
				{:else if user.status.kind === 'paused'}
					<span class="badge off">Paused</span>
				{/if}
				{#if data.twoFactorOn[user.id] !== undefined}
					<span class="badge on"><IconShieldLock size={14} /> Two-factor</span>
				{/if}
			</span>
			<span class="meta">{user.email}</span>
			{#if groupsOf(user.id).length > 0}
				<span class="groups">
					{#each groupsOf(user.id) as group (group.id)}
						<span class="group">{group.name}</span>
					{/each}
				</span>
			{/if}
		</span>
		<span class="side">
			<span class="method">
				{#if user.hasPassword}<IconKey size={14} />{/if}
				{signInSummary(user)}
			</span>
			<span class="meta">
				{user.lastSignIn.kind === 'at' ? formatRelative(user.lastSignIn.iso, clock.now) : 'Never'}
			</span>
		</span>
	</ListRow>
{/snippet}

<ListCard
	heading={undefined}
	actions={undefined}
	label="Users"
	items={data.users}
	key={(user: UserView) => user.id}
	row={userRow}
	empty="Nobody yet."
/>

<Modal open={panel.kind === 'add'} title="Add a user" onclose={close}>
	<UserForm bind:name bind:email bind:role emailEditable={{ kind: 'yes' }} />
	<SignInChoice
		bind:choice={signIn}
		bind:password
		emailReady={data.emailReady}
		emailWorks={data.emailWorks}
	/>
	<GroupPicker groups={data.userGroups} bind:chosen={groupIds} />
	{#if problem !== undefined}<p class="problem" role="alert">{problem}</p>{/if}
	{#snippet footer()}
		<Button variant="secondary" size="compact" type="button" onclick={close}>Cancel</Button>
		<Button variant="primary" size="compact" type="button" onclick={() => void saveAdd()}>
			{busy ? 'Adding…' : 'Add user'}
		</Button>
	{/snippet}
</Modal>

<InvitationLink {link} onclose={() => (link = { kind: 'closed' })} />

<Modal
	open={panel.kind === 'view' && selected !== undefined}
	title={selected?.name ?? ''}
	onclose={close}
>
	{#if selected !== undefined}
		<dl class="facts">
			<dt>Email</dt>
			<dd>{selected.email}</dd>
			<dt>Role</dt>
			<dd>{roleLabel(selected.role)}</dd>
			<dt>Status</dt>
			<dd>{statusText(selected)}</dd>
			<dt>Groups</dt>
			<dd>
				{groupsOf(selected.id).length === 0
					? 'None, so no machines unless they are an admin'
					: groupsOf(selected.id)
							.map((group) => group.name)
							.join(', ')}
			</dd>
			<dt>Signs in with</dt>
			<dd>{signInSummary(selected)}</dd>
			<dt>Two-factor</dt>
			<dd>
				{data.twoFactorOn[selected.id] === undefined
					? 'Off'
					: `On, turned on ${formatRelative(data.twoFactorOn[selected.id] ?? '', clock.now)}`}
			</dd>
			<dt>Last sign-in</dt>
			<dd>
				{selected.lastSignIn.kind === 'at'
					? formatRelative(selected.lastSignIn.iso, clock.now)
					: 'Never'}
			</dd>
		</dl>
		{#if selected.status.kind === 'paused'}
			<ResumeAccount
				user={selected}
				reason={selected.status.reason}
				pausedIso={selected.status.pausedIso}
				now={clock.now}
				own={selected.id === data.me}
				onresumed={() => {
					close();
					void refreshAll();
				}}
			/>
		{/if}
	{/if}
	{#snippet footer()}
		{#if selected !== undefined}
			{@const user = selected}
			{#if data.twoFactorOn[user.id] !== undefined && user.id !== data.me}
				<Button
					variant="secondary"
					size="compact"
					type="button"
					onclick={() => void resetTwoFactor(user)}
				>
					Reset two-factor
				</Button>
			{/if}
			{#if canInvite(user)}
				<Button variant="secondary" size="compact" type="button" onclick={() => void invite(user)}>
					Send invitation
				</Button>
			{/if}
			{#if user.status.kind !== 'disabled'}
				{#if user.id !== data.me}
					<Button
						variant="secondary"
						size="compact"
						type="button"
						onclick={() => void disable(user)}
					>
						Disable
					</Button>
				{/if}
			{:else}
				<Button variant="secondary" size="compact" type="button" onclick={() => void enable(user)}>
					Enable
				</Button>
			{/if}
			<Button
				variant="primary"
				size="compact"
				type="button"
				onclick={() => {
					openEdit(user);
				}}
			>
				Edit
			</Button>
		{/if}
	{/snippet}
</Modal>

<Modal
	open={panel.kind === 'edit' && selected !== undefined}
	title="Edit {selected?.name ?? ''}"
	onclose={close}
>
	{#if selected !== undefined}
		<UserForm
			bind:name
			bind:email
			bind:role
			emailEditable={selected.providerNames.length > 0
				? { kind: 'no', providerNames: selected.providerNames }
				: { kind: 'yes' }}
		/>
		{#if selected.id === data.me}
			<OwnPassword
				bind:current={currentPassword}
				bind:password
				bind:change={signInChange}
				hasPassword={selected.hasPassword}
				providerNames={selected.providerNames}
			/>
		{:else if selected.role === 'member'}
			<SignInChangeField
				bind:change={signInChange}
				bind:password
				hasPassword={selected.hasPassword}
				emailReady={data.emailReady}
				providerTwoFactor={data.providerTwoFactor}
			/>
		{:else}
			<p class="hint">Admins change how they sign in themselves, from their own entry here.</p>
		{/if}
		<GroupPicker groups={data.userGroups} bind:chosen={groupIds} />
		{#if problem !== undefined}<p class="problem" role="alert">{problem}</p>{/if}
	{/if}
	{#snippet footer()}
		{#if selected !== undefined}
			{@const user = selected}
			<Button
				variant="secondary"
				size="compact"
				type="button"
				onclick={() => (panel = { kind: 'view', id: user.id })}
			>
				Cancel
			</Button>
			<Button variant="primary" size="compact" type="button" onclick={() => void saveEdit(user)}>
				{busy ? 'Saving…' : 'Save'}
			</Button>
		{/if}
	{/snippet}
</Modal>

<style>
	.hint {
		color: var(--muted);
		font-size: var(--text-xs);
	}

	.avatar {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 40px;
		height: 40px;
		flex-shrink: 0;
		border-radius: var(--radius-round);
		background: var(--brand-tint);
		color: var(--brand);
		font-weight: var(--weight-bold);
	}

	.body {
		display: grid;
		flex: 1;
		min-width: 0;
	}

	.name {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-2);
		font-weight: var(--weight-semibold);
	}

	.badge {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		padding: 0 var(--space-2);
		border-radius: var(--radius-pill);
		background: var(--warning-bg);
		color: var(--warning);
		font-size: var(--text-xs);
	}

	.badge.on {
		background: var(--success-bg);
		color: var(--success);
	}

	.badge.off {
		background: var(--surface-muted);
		color: var(--muted);
	}

	.meta {
		color: var(--muted);
		font-size: var(--text-xs);
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.side {
		display: grid;
		justify-items: end;
		gap: var(--space-1);
		flex-shrink: 0;
	}

	.method {
		display: inline-flex;
		align-items: center;
		gap: var(--space-1);
		padding: var(--space-0-5) var(--space-2);
		border-radius: var(--radius-pill);
		background: var(--surface-muted);
		color: var(--text-soft);
		font-size: var(--text-xs);
	}

	.facts {
		display: grid;
		grid-template-columns: auto 1fr;
		gap: var(--space-2) var(--space-4);
		margin: 0;
		font-size: var(--text-sm);
	}

	dt {
		color: var(--muted);
	}

	dd {
		margin: 0;
		overflow-wrap: anywhere;
	}

	.groups {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-1);
		margin-top: var(--space-1);
	}

	.group {
		padding: 0 var(--space-2);
		border-radius: var(--radius-pill);
		background: var(--brand-tint);
		color: var(--brand);
		font-size: var(--text-xs);
	}

	.problem {
		color: var(--danger);
		font-size: var(--text-sm);
	}
</style>

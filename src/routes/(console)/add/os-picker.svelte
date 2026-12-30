<script lang="ts">
	import { IconBrandApple, IconBrandUbuntu, IconBrandWindows } from '@tabler/icons-svelte-runes';
	import type { OsFamily } from '#lib/domain/machines/machine.ts';

	/** The computer's operating system; nothing is chosen until the admin chooses. */
	let { value = $bindable() }: { value: OsFamily | null } = $props();

	const systems = [
		{ id: 'linux', label: 'Linux', icon: IconBrandUbuntu },
		{ id: 'windows', label: 'Windows', icon: IconBrandWindows },
		{ id: 'macos', label: 'macOS', icon: IconBrandApple }
	] as const;
</script>

<div class="targets" role="group" aria-label="Operating system">
	{#each systems as item (item.id)}
		<button
			data-raw-button="card"
			type="button"
			class="target"
			aria-pressed={value === item.id}
			onclick={() => (value = item.id)}
		>
			<item.icon size={20} stroke={1.75} />
			{item.label}
		</button>
	{/each}
</div>

<style>
	.targets {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: var(--space-2);
	}

	.target {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: var(--space-2);
		height: 44px;
		border: 1px solid var(--border);
		border-radius: var(--radius-pill);
		background: var(--surface);
		color: var(--text-soft);
		font-size: var(--text-sm);
		font-weight: var(--weight-medium);
		cursor: pointer;
	}

	.target[aria-pressed='true'] {
		border-color: var(--brand);
		background: var(--brand-tint);
		color: var(--brand);
	}
</style>

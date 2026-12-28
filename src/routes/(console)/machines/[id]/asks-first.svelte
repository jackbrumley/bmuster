<script lang="ts">
	import { IconUserQuestion } from '@tabler/icons-svelte-runes';
	import EmptyState from '#lib/ui/empty-state.svelte';

	/** Shown on a machine tab held back by a rule that asks first (SPEC-RECHECK part B). */
</script>

<EmptyState
	icon={IconUserQuestion}
	title="Your access asks the person at the screen first."
	detail="BMuster cannot ask yet, so ask an admin to make the rule connect without asking."
	children={undefined}
/>

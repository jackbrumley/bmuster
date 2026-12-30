<script lang="ts">
	import PublicPage from '#lib/shell/public-page.svelte';
	import Button from '#lib/ui/button.svelte';

	/** All a paused person sees (SPEC-RISKY-ACTIONS part 2): what happened, and whom to ask. */
</script>

<PublicPage width="compact">
	<h1>Your account is paused</h1>
	<p>
		BMuster stopped it because of what was done with it a moment ago. Nothing is lost: your groups,
		links and settings are kept.
	</p>
	<p>
		Ask another admin to look at it and let it work again. They have been told. If you did not do
		anything unusual, tell them that: someone else may be using your account.
	</p>
	<form method="POST" action="/logout">
		<Button variant="secondary" size="large" type="submit" onclick={undefined}>Sign out</Button>
	</form>
</PublicPage>

<style>
	h1 {
		font-size: var(--text-xl);
		font-weight: var(--weight-bold);
	}

	p {
		color: var(--text-soft);
	}
</style>

<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import PublicPage from '#lib/shell/public-page.svelte';
	import Consent from './consent.svelte';
	import type { PageProps } from './$types';

	/** Connect an AI assistant (SPEC-MCP M7): the consent screen, outside the console frame. */
	let { data, form }: PageProps = $props();

	type Outcome = ComponentProps<typeof Consent>['outcome'];

	function outcomeOf(refused: PageProps['form']): Outcome {
		switch (refused?.kind) {
			case undefined:
				return { kind: 'none' };
			case 'recheck':
				return { kind: 'wrong-answer', message: refused.message };
			case 'invalid':
			case 'paused':
				return { kind: 'refused', message: refused.message };
			case 'not-allowed':
				return {
					kind: 'refused',
					message: `You may not connect ${refused.assistantName}. Ask an admin to add you to the group of people who may.`
				};
		}
	}
</script>

<PublicPage width="compact">
	<Consent
		view={data.view}
		request={data.request}
		userName={data.userName}
		proof={data.proof}
		outcome={outcomeOf(form)}
	/>
</PublicPage>

import { createRawSnippet } from 'svelte';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import Button from './button.svelte';

const label = (text: string) => createRawSnippet(() => ({ render: () => `<span>${text}</span>` }));

describe('Button', () => {
	it('U1: a label wider than its row wraps inside the button, whatever the font', async () => {
		const screen = await render(Button, {
			variant: 'secondary',
			size: 'compact',
			type: 'button',
			onclick: () => undefined,
			children: label('…and ask to run commands on all machines')
		});
		const row = screen.container;
		row.style.display = 'flex';
		row.style.flexWrap = 'wrap';
		row.style.width = '160px';
		const button = screen.getByRole('button').element();
		expect(button.getBoundingClientRect().width).toBeLessThanOrEqual(160);
		expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth);
	});
});

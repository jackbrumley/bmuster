import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { InputMessage } from '#lib/domain/desktop/messages.ts';
import '#lib/ui/design-tokens.css';
import KeyBar from './key-bar.svelte';

// SPEC-DESKTOP 21.11: C39; SPEC-PHONE-SESSIONS PS14.

async function setup() {
	const sent: InputMessage[] = [];
	const onpaste = vi.fn();
	const screen = await render(KeyBar, {
		osFamily: 'windows',
		send: (message: InputMessage) => {
			sent.push(message);
		},
		onkeyboard: undefined,
		onpaste
	});
	const typing = screen.getByRole('textbox', { name: 'Type on the machine' }).element();
	return { screen, sent, onpaste, typing };
}

function input(typing: Element, init: InputEventInit) {
	typing.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, ...init }));
}

describe('the phone keyboard and the clipboard', () => {
	it('C39: a paste goes to the clipboard, not typed; typing stays typing', async () => {
		const { sent, onpaste, typing } = await setup();
		const pasted = new DataTransfer();
		pasted.setData('text/plain', 'a long line from my phone');
		input(typing, { inputType: 'insertFromPaste', dataTransfer: pasted });
		expect(onpaste).toHaveBeenCalledWith('a long line from my phone');
		expect(sent).toEqual([]);
		input(typing, { inputType: 'insertText', data: 'hello world' });
		expect(sent).toEqual([{ type: 'text', text: 'hello world' }]);
		expect(onpaste).toHaveBeenCalledTimes(1);
	});

	it('C39: a composed word is typed when the composition ends, and the box is emptied', async () => {
		const { sent, typing } = await setup();
		input(typing, { inputType: 'insertCompositionText', data: 'wor' });
		expect(sent).toEqual([]);
		typing.append('word');
		typing.dispatchEvent(new Event('input', { bubbles: true }));
		typing.dispatchEvent(new CompositionEvent('compositionend', { data: 'word', bubbles: true }));
		expect(sent).toEqual([{ type: 'text', text: 'word' }]);
		await expect.poll(() => typing.textContent).toBe('');
	});

	it('C39: a long composition goes in pieces the agent takes', async () => {
		const { sent, typing } = await setup();
		const long = 'é'.repeat(300);
		typing.dispatchEvent(new CompositionEvent('compositionend', { data: long, bubbles: true }));
		expect(sent).toEqual([
			{ type: 'text', text: 'é'.repeat(256) },
			{ type: 'text', text: 'é'.repeat(44) }
		]);
	});
});

describe('the keys', () => {
	const key = (code: string, name: string, down: boolean): InputMessage => ({
		type: 'key',
		code,
		key: name,
		down,
		altGr: false
	});

	it('PS14: Return and Backspace go to the machine, inside latched Ctrl and Alt, which then let go', async () => {
		const { screen, sent } = await setup();
		const press = (name: string) => screen.getByRole('button', { name, exact: true }).click();
		await press('Return');
		await press('Backspace');
		expect(sent.splice(0)).toEqual([
			key('Enter', 'Enter', true),
			key('Enter', 'Enter', false),
			key('Backspace', 'Backspace', true),
			key('Backspace', 'Backspace', false)
		]);

		await press('Ctrl, for the next key');
		await press('Backspace');
		expect(sent.splice(0)).toEqual([
			key('ControlLeft', 'Control', true),
			key('Backspace', 'Backspace', true),
			key('Backspace', 'Backspace', false),
			key('ControlLeft', 'Control', false)
		]);

		await press('Ctrl, for the next key');
		await press('Alt, for the next key');
		await press('Return');
		expect(sent.splice(0)).toEqual([
			key('ControlLeft', 'Control', true),
			key('AltLeft', 'Alt', true),
			key('Enter', 'Enter', true),
			key('Enter', 'Enter', false),
			key('AltLeft', 'Alt', false),
			key('ControlLeft', 'Control', false)
		]);
		await press('Return');
		expect(sent).toHaveLength(2);
	});

	it('PS14: the keys make two even rows on a 360px phone and one on a wide screen', async () => {
		const { screen } = await setup();
		const rows = (width: number): number[] => {
			screen.container.style.width = `${width}px`;
			const tops = screen
				.getByRole('toolbar', { name: 'Keys' })
				.getByRole('button')
				.elements()
				.map((button) => Math.round(button.getBoundingClientRect().top));
			return [...new Set(tops)].map((top) => tops.filter((other) => other === top).length);
		};
		// 360px less the sheet's padding; 412px, a common larger phone; a side panel's half screen.
		expect(rows(336)).toEqual([6, 6]);
		expect(rows(388)).toEqual([6, 6]);
		expect(rows(309)).toEqual([6, 6]);
		expect(rows(640)).toEqual([12]);
	});
});

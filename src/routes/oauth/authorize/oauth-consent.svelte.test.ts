import '../../../app.css';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import Consent from './consent.svelte';

/** SPEC-MCP M7: what a person sees before an AI assistant may act as them. */

const REQUEST = 'client_id=https%3A%2F%2Fclaude.ai%2Foauth%2Fclaude-code-client-metadata&state=abc';

describe('the consent screen (SPEC-MCP M7)', () => {
	it('M7: names the assistant and its host, where it returns to, what it may do, with Allow and Cancel', async () => {
		const screen = await render(Consent, {
			view: {
				kind: 'ask',
				assistant: { name: 'Claude', identity: { kind: 'verified', host: 'claude.ai' } },
				redirect: { kind: 'web', host: 'claude.ai' },
				scopes: ['machines:read', 'offline_access']
			},
			request: REQUEST,
			userName: 'Jack Brumley',
			proof: { kind: 'none' },
			outcome: { kind: 'none' }
		});
		await expect
			.element(screen.getByRole('heading', { name: 'Claude wants to act as you on BMuster' }))
			.toBeVisible();
		await expect.element(screen.getByText(/Its details come from/)).toBeVisible();
		await expect.element(screen.getByText(/Afterwards you go back to/)).toBeVisible();
		await expect
			.element(screen.getByText(/See the machines open to AI, of those you can see yourself/))
			.toBeVisible();
		await expect
			.element(
				screen.getByText(
					"It acts as you. Every command still needs a person's approval in BMuster."
				)
			)
			.toBeVisible();
		const allow = screen.getByRole('button', { name: 'Allow' });
		const cancel = screen.getByRole('button', { name: 'Cancel' });
		await expect.element(allow).toBeVisible();
		await expect.element(cancel).toBeVisible();
		// Both post to an address that carries the request as it came.
		expect(allow.element().closest('form')?.getAttribute('action')).toBe(`?/allow&${REQUEST}`);
		expect(cancel.element().closest('form')?.getAttribute('action')).toBe(`?/cancel&${REQUEST}`);
	});

	it('M39: the scope lines say viewing needs AI can view and asking needs AI commands', async () => {
		const screen = await render(Consent, {
			view: {
				kind: 'ask',
				assistant: { name: 'Claude', identity: { kind: 'verified', host: 'claude.ai' } },
				redirect: { kind: 'web', host: 'claude.ai' },
				scopes: ['machines:read', 'commands:run']
			},
			request: REQUEST,
			userName: 'Jack Brumley',
			proof: { kind: 'none' },
			outcome: { kind: 'none' }
		});
		await expect
			.element(
				screen.getByText(
					/See the machines open to AI, of those you can see yourself \(AI can view or AI commands\)/
				)
			)
			.toBeVisible();
		await expect
			.element(
				screen.getByText(
					/Ask to run commands on the machines where you have Run commands and AI commands/
				)
			)
			.toBeVisible();
	});

	it('M7: warns about an unverified assistant and a loopback redirect', async () => {
		const screen = await render(Consent, {
			view: {
				kind: 'ask',
				assistant: { name: 'Totally Claude', identity: { kind: 'unverified' } },
				redirect: { kind: 'loopback' },
				scopes: ['machines:read']
			},
			request: REQUEST,
			userName: 'Jack Brumley',
			proof: { kind: 'none' },
			outcome: { kind: 'none' }
		});
		await expect.element(screen.getByText('Unverified assistant')).toBeVisible();
		await expect.element(screen.getByText('Returns to a program on this computer')).toBeVisible();
	});

	it('M7: someone outside the connect group is told so, and can only cancel', async () => {
		const screen = await render(Consent, {
			view: {
				kind: 'not-allowed',
				assistant: { name: 'Claude', identity: { kind: 'verified', host: 'claude.ai' } }
			},
			request: REQUEST,
			userName: 'Jack Brumley',
			proof: { kind: 'none' },
			outcome: { kind: 'none' }
		});
		await expect.element(screen.getByText('You cannot connect an AI assistant')).toBeVisible();
		expect(screen.container.querySelector('form[action^="?/allow"]')).toBeNull();
		await expect.element(screen.getByRole('button', { name: 'Cancel' })).toBeVisible();
	});

	const ASK = {
		view: {
			kind: 'ask' as const,
			assistant: { name: 'Claude', identity: { kind: 'verified' as const, host: 'claude.ai' } },
			redirect: { kind: 'web' as const, host: 'claude.ai' },
			scopes: ['machines:read' as const]
		},
		request: REQUEST,
		userName: 'Jack Brumley'
	};

	it.each([
		{ kind: 'password' as const, label: 'Your password', name: 'password' },
		{ kind: 'code' as const, label: 'Code from your authenticator app', name: 'code' }
	])(
		'RC3: asks for the $kind beside Allow, says what was wrong under the box, and Cancel sends none of it',
		async ({ kind, label, name }) => {
			const screen = await render(Consent, {
				...ASK,
				proof: { kind, message: 'This change needs to know it is you.' },
				outcome: { kind: 'wrong-answer', message: 'That is not right.' }
			});
			await expect.element(screen.getByText('This change needs to know it is you.')).toBeVisible();
			const box = screen.getByLabelText(new RegExp(`^${label}`));
			await expect.element(box).toHaveValue('');
			await expect.element(box).toHaveAttribute('aria-invalid', 'true');
			const described = box.element().getAttribute('aria-describedby') ?? '';
			expect(document.getElementById(described)?.textContent).toBe('That is not right.');
			await expect.element(box).toBeRequired();
			await box.fill('typed');
			const formOf = (button: string) =>
				screen.getByRole('button', { name: button }).element().closest('form') ?? undefined;
			expect([...new FormData(formOf('Allow')).entries()]).toEqual([[name, 'typed']]);
			expect([...new FormData(formOf('Cancel')).entries()]).toEqual([]);
		}
	);

	it('RC5: someone who must sign in again is told so, and can only cancel', async () => {
		const screen = await render(Consent, {
			...ASK,
			proof: { kind: 'sign-in-again', message: 'Sign out and sign in again to make it.' },
			outcome: { kind: 'none' }
		});
		await expect.element(screen.getByText(/Sign out and sign in again to make it\./)).toBeVisible();
		expect(screen.container.querySelector('form[action^="?/allow"]')).toBeNull();
		await expect.element(screen.getByRole('button', { name: 'Cancel' })).toBeVisible();
	});
});

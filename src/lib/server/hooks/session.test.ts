import type { RequestEvent } from '@sveltejs/kit';
import { describe, expect, it, vi } from 'vitest';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import { database } from '#lib/server/database/app-database.ts';
import { SESSION_COOKIE, startSession } from '#lib/server/services/auth/sessions.ts';
import { pauseAccount } from '#lib/server/services/users/account-pause.ts';
import { toConsoleUser } from '#lib/server/services/users/users.ts';
import { addTestUser, CLIENT } from '#tests/helpers/people.ts';
import { clientAddress } from './client-address.ts';
import { session } from './session.ts';

/** Two admins, so that one can be paused: a session of the first, started after `pause`. */
async function person(paused: boolean) {
	const add = async (): Promise<ConsoleUser> =>
		toConsoleUser(
			await addTestUser(database, {
				email: `session-${crypto.randomUUID()}@example.com`,
				role: 'admin',
				password: null
			})
		);
	const user = await add();
	await add();
	if (paused) {
		expect(pauseAccount(database, user.id, 'Reads secrets', '192.0.2.7', Date.now())).toBe(
			'paused'
		);
	}
	return { user, token: startSession(database, user.id, false, CLIENT, Date.now()).token };
}

function ask(token: string, routeId: string, accept: string) {
	const locals: Partial<App.Locals> = {};
	const event: unknown = {
		url: new URL(`https://bmuster.test${routeId}`),
		route: { id: routeId },
		locals,
		getClientAddress: () => '192.0.2.7',
		request: new Request('https://bmuster.test/', { headers: { accept } }),
		cookies: {
			get: (name: string) => (name === SESSION_COOKIE ? token : undefined),
			delete: vi.fn()
		}
	};
	const resolve = vi.fn(() => Promise.resolve(new Response('the app')));
	const reply = Promise.resolve(
		clientAddress({
			event: event as RequestEvent,
			resolve: async (seen) => session({ event: seen, resolve })
		})
	);
	return { locals, resolve, reply };
}

describe('a paused account (SPEC-RISKY-ACTIONS part 2)', () => {
	it('RA9: reaches no page and no endpoint, whatever they ask for themselves', async () => {
		const { token } = await person(true);
		const page = ask(token, '/(console)/machines/[id]', 'text/html');
		const reply = await page.reply;
		expect(reply.status).toBe(303);
		expect(reply.headers.get('location')).toBe('/account-paused');
		expect(page.resolve).not.toHaveBeenCalled();
		const endpoint = ask(token, '/api/commands/runs', 'application/json');
		expect((await endpoint.reply).status).toBe(403);
		expect(endpoint.resolve).not.toHaveBeenCalled();
	});

	it('RA9: still sees why, and can sign out', async () => {
		const { user, token } = await person(true);
		const why = ask(token, '/account-paused', 'text/html');
		expect(await (await why.reply).text()).toBe('the app');
		expect(why.locals.session).toEqual({ kind: 'none' });
		const leaving = ask(token, '/logout', 'text/html');
		await leaving.reply;
		expect(leaving.locals.session).toEqual({ kind: 'signed-in', user });
	});

	it('RA9: everybody else goes on as before', async () => {
		const { user, token } = await person(false);
		const page = ask(token, '/(console)', 'text/html');
		expect(await (await page.reply).text()).toBe('the app');
		expect(page.locals.session).toEqual({ kind: 'signed-in', user });
	});
});

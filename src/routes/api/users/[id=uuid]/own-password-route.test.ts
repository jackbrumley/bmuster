import type { RequestEvent } from '@sveltejs/kit';
import { describe, expect, it } from 'vitest';
import { database } from '#lib/server/database/app-database.ts';
import { verifyPassword } from '#lib/server/services/auth/passwords.ts';
import { findSession, SESSION_COOKIE, startSession } from '#lib/server/services/auth/sessions.ts';
import { findUserById, toConsoleUser, type UserRow } from '#lib/server/services/users/users.ts';
import { addTestUser, CLIENT, PASSWORD } from '#tests/helpers/people.ts';
import { PATCH } from './+server.ts';

const NEW = 'a brand new password';

const person = (role: 'admin' | 'member') =>
	addTestUser(database, {
		email: `own-password-${crypto.randomUUID()}@example.com`,
		role,
		password: PASSWORD
	});

function change(actor: UserRow, target: UserRow, token: string, body: unknown) {
	const url = new URL(`https://bmuster.test/api/users/${target.id}`);
	const cookies: Pick<RequestEvent['cookies'], 'get'> = {
		get: (name) => (name === SESSION_COOKIE ? token : undefined)
	};
	const event: unknown = {
		locals: { session: { kind: 'signed-in', user: toConsoleUser(actor) } },
		params: { id: target.id },
		url,
		cookies,
		getClientAddress: () => `192.0.2.${String(Math.floor(Math.random() * 250) + 1)}`,
		request: new Request(url, { method: 'PATCH', body: JSON.stringify(body) })
	};
	return PATCH(event as Parameters<typeof PATCH>[0]);
}

const hasPassword = async (user: UserRow, typed: string): Promise<boolean> =>
	verifyPassword(findUserById(database, user.id)?.passwordHash ?? '', typed);

describe('PATCH /api/users/<id>: your own password (SPEC-PHONE-SESSIONS part G)', () => {
	it('PS19: takes the current one, ends the other console sessions and keeps this one', async () => {
		const admin = await person('admin');
		const here = startSession(database, admin.id, false, CLIENT, Date.now()).token;
		const elsewhere = startSession(database, admin.id, false, CLIENT, Date.now()).token;
		const send = (current: string) =>
			change(admin, admin, here, {
				action: 'set-own-password',
				current: { kind: 'password', password: current },
				password: NEW
			});
		expect((await send('not my password')).status).toBe(403);
		expect(await hasPassword(admin, PASSWORD)).toBe(true);
		expect((await send(PASSWORD)).status).toBe(200);
		expect(await hasPassword(admin, NEW)).toBe(true);
		expect(findSession(database, here, true, Date.now()).kind).toBe('active');
		expect(findSession(database, elsewhere, true, Date.now()).kind).toBe('none');
	});

	it('PS19: neither action stands in for the other', async () => {
		const admin = await person('admin');
		const member = await person('member');
		const { token } = startSession(database, admin.id, false, CLIENT, Date.now());
		// The member reset, aimed at oneself: no current password was asked for.
		const reset = await change(admin, admin, token, {
			action: 'set-password',
			password: NEW,
			recheck: { kind: 'password', password: PASSWORD }
		});
		expect(reset.status).toBe(409);
		expect(await hasPassword(admin, PASSWORD)).toBe(true);
		// One's own, aimed at someone else: changes neither.
		const own = await change(admin, member, token, {
			action: 'set-own-password',
			current: { kind: 'password', password: PASSWORD },
			password: NEW
		});
		expect(own.status).toBe(403);
		expect(await hasPassword(admin, PASSWORD)).toBe(true);
		expect(await hasPassword(member, PASSWORD)).toBe(true);
	});
});

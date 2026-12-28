import type { RequestEvent } from '@sveltejs/kit';
import { describe, expect, it, vi } from 'vitest';
import { database } from '#lib/server/database/app-database.ts';
import { originCheck } from '#lib/server/hooks/origin-check.ts';
import type { startOidcLink as StartOidcLink } from '#lib/server/services/auth/oidc-sign-in.ts';
import { startOidcLink } from '#lib/server/services/auth/oidc-sign-in.ts';
import { SESSION_COOKIE, startSession } from '#lib/server/services/auth/sessions.ts';
import { toConsoleUser } from '#lib/server/services/users/users.ts';
import { addTestUser, CLIENT } from '#tests/helpers/people.ts';
import { POST } from './+server.ts';

// Reaching a provider is oidc-sign-in.test.ts's; here it is only what the route passes on.
vi.mock('#lib/server/services/auth/oidc-sign-in.ts', async (importOriginal) => ({
	...(await importOriginal<object>()),
	startOidcLink: vi.fn<typeof StartOidcLink>()
}));

const PROVIDER_ID = '55555555-5555-4555-8555-555555555555';
const PATH = `https://bmuster.test/api/account/providers/${PROVIDER_ID}/link`;

function post(session: unknown, token: string | undefined, origin: string) {
	const url = new URL(PATH);
	const set = vi.fn<RequestEvent['cookies']['set']>();
	const event: unknown = {
		locals: { session },
		params: { id: PROVIDER_ID },
		url,
		cookies: { get: (name: string) => (name === SESSION_COOKIE ? token : undefined), set },
		getClientAddress: () => CLIENT.ip,
		request: new Request(url, {
			method: 'POST',
			headers: { origin },
			body: JSON.stringify({ recheck: { kind: 'none' } })
		})
	};
	return { event: event as Parameters<typeof POST>[0], set };
}

describe('POST /api/account/providers/<id>/link (SPEC-PHONE-SESSIONS part G)', () => {
	it('PS21: starts it for the signed-in person, with the flow in an HttpOnly cookie', async () => {
		const user = toConsoleUser(
			await addTestUser(database, {
				email: `link-${crypto.randomUUID()}@example.com`,
				role: 'member',
				password: null
			})
		);
		const { token } = startSession(database, user.id, false, CLIENT, Date.now());
		vi.mocked(startOidcLink).mockResolvedValue({
			kind: 'redirect',
			authorizationUrl: new URL('https://login.example.com/authorize?state=abc'),
			flowCookie: 'sealed'
		});
		const { event, set } = post({ kind: 'signed-in', user }, token, 'https://bmuster.test');
		const response = await POST(event);
		expect(await response.json()).toEqual({
			authorizationUrl: 'https://login.example.com/authorize?state=abc'
		});
		expect(vi.mocked(startOidcLink).mock.calls[0]?.[2]).toMatchObject({
			redirectUri: `https://bmuster.test/auth/oidc/${PROVIDER_ID}/callback`,
			person: { user, sessionToken: token }
		});
		expect(set).toHaveBeenCalledExactlyOnceWith(
			'bmuster_oidc',
			'sealed',
			expect.objectContaining({ httpOnly: true, secure: true, sameSite: 'lax' })
		);

		vi.mocked(startOidcLink).mockResolvedValue({ kind: 'refused', status: 403, message: 'No.' });
		const refused = post({ kind: 'signed-in', user }, token, 'https://bmuster.test');
		expect((await POST(refused.event)).status).toBe(403);
		expect(refused.set).not.toHaveBeenCalled();
	});

	it('PS21: refuses anyone signed out, and a request from another site', async () => {
		const signedOut = post({ kind: 'none' }, undefined, 'https://bmuster.test');
		expect((await POST(signedOut.event)).status).toBe(401);
		const resolve = vi.fn<() => Promise<Response>>();
		const crossSite = post({ kind: 'none' }, undefined, 'https://evil.example');
		const response = await originCheck({ event: crossSite.event, resolve });
		expect(response.status).toBe(403);
		expect(resolve).not.toHaveBeenCalled();
	});
});

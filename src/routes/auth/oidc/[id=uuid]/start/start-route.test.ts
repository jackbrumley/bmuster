import type { RequestEvent } from '@sveltejs/kit';
import { describe, expect, it, vi } from 'vitest';
import type { startOidcSignIn as StartOidcSignIn } from '#lib/server/services/auth/oidc-sign-in.ts';
import { FLOW_COOKIE, startOidcSignIn } from '#lib/server/services/auth/oidc-sign-in.ts';
import { GET } from './+server.ts';

// The flow itself is oidc-sign-in.test.ts's; here it is that the browser really leaves for the provider.
vi.mock('#lib/server/services/auth/oidc-sign-in.ts', async (importOriginal) => ({
	...(await importOriginal<object>()),
	startOidcSignIn: vi.fn<typeof StartOidcSignIn>()
}));

function visit() {
	const url = new URL('https://bmuster.test/auth/oidc/p/start?returnTo=%2F');
	const set = vi.fn<RequestEvent['cookies']['set']>();
	const event: unknown = {
		locals: { session: { kind: 'none' } },
		params: { id: 'p' },
		url,
		cookies: { get: () => undefined, set, delete: () => undefined },
		request: new Request(url)
	};
	return { run: async () => GET(event as Parameters<typeof GET>[0]), set };
}

describe('starting sign-in with a provider (SPEC-SIGN-IN S10)', () => {
	it('S10: sends the browser to the provider, on another site, with the flow cookie', async () => {
		const authorizationUrl = new URL(
			'https://login.microsoftonline.com/tenant/oauth2/v2.0/authorize?client_id=c'
		);
		vi.mocked(startOidcSignIn).mockResolvedValue({
			kind: 'redirect',
			authorizationUrl,
			flowCookie: 'sealed'
		});
		const { run, set } = visit();
		await expect(run()).rejects.toMatchObject({ status: 303, location: authorizationUrl.href });
		expect(set.mock.calls[0]?.slice(0, 2)).toEqual([FLOW_COOKIE, 'sealed']);
	});

	it('S10: a provider that cannot be used says why', async () => {
		vi.mocked(startOidcSignIn).mockResolvedValue({ kind: 'refused', status: 404, message: 'No.' });
		await expect(visit().run()).rejects.toMatchObject({ status: 404, body: { message: 'No.' } });
	});
});

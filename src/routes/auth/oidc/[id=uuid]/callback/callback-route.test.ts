import type { RequestEvent } from '@sveltejs/kit';
import { describe, expect, it, vi } from 'vitest';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import type { completeOidc as CompleteOidc } from '#lib/server/services/auth/oidc-sign-in.ts';
import { completeOidc } from '#lib/server/services/auth/oidc-sign-in.ts';
import { CLIENT } from '#tests/helpers/people.ts';
import { load } from './+page.server.ts';

// The flow itself is oidc-sign-in.test.ts's; here it is what the route does with the outcome.
vi.mock('#lib/server/services/auth/oidc-sign-in.ts', async (importOriginal) => ({
	...(await importOriginal<object>()),
	completeOidc: vi.fn<typeof CompleteOidc>()
}));

const ADA: ConsoleUser = { id: 'ada', name: 'Ada', email: 'ada@example.com', role: 'admin' };

function visit(session: unknown) {
	const url = new URL('https://bmuster.test/auth/oidc/p/callback?code=c&state=s');
	const set = vi.fn<RequestEvent['cookies']['set']>();
	const event: unknown = {
		locals: { session },
		params: { id: 'p' },
		url,
		cookies: { get: () => 'sealed', set, delete: () => undefined },
		getClientAddress: () => CLIENT.ip,
		request: new Request(url)
	};
	return { run: async () => load(event as Parameters<typeof load>[0]), set };
}

describe('the provider callback (SPEC-PHONE-SESSIONS part G)', () => {
	it('PS21: a link goes back to Account and sets no session cookie', async () => {
		vi.mocked(completeOidc).mockResolvedValue({ kind: 'linked' });
		const { run, set } = visit({ kind: 'signed-in', user: ADA });
		await expect(run()).rejects.toMatchObject({ status: 303, location: '/account' });
		expect(vi.mocked(completeOidc).mock.calls[0]?.[2].signedIn).toEqual(ADA);
		expect(set).not.toHaveBeenCalled();
	});

	it('PS21: a refused link says so, with nobody signed in passed on as nobody', async () => {
		vi.mocked(completeOidc).mockResolvedValue({
			kind: 'refused',
			purpose: 'link',
			message: 'No.',
			reason: 'someone-else-signed-in'
		});
		const { run, set } = visit({ kind: 'none' });
		expect(await run()).toEqual({ message: 'No.', purpose: 'link' });
		expect(vi.mocked(completeOidc).mock.calls[0]?.[2].signedIn).toBeUndefined();
		expect(set).not.toHaveBeenCalled();
	});
});

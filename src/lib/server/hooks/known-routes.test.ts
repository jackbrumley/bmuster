import { readFileSync } from 'node:fs';
import type { RequestEvent } from '@sveltejs/kit';
import { describe, expect, it, vi } from 'vitest';
import { knownRoutes } from './known-routes.ts';

function ask(routeId: string | null, cookie: string | undefined) {
	const event: unknown = { route: { id: routeId }, cookies: { get: () => cookie } };
	const resolve = vi.fn(() => Promise.resolve(new Response('the app')));
	return { resolve, reply: knownRoutes({ event: event as RequestEvent, resolve }) };
}

describe('addresses BMuster does not have (SPEC-ADMIN-SAFETY part 14)', () => {
	it('AS41: a stranger gets a bare 404 before anything else runs', async () => {
		const { resolve, reply } = ask(null, undefined);
		expect((await reply).status).toBe(404);
		expect(resolve).not.toHaveBeenCalled();
		expect(readFileSync('src/hooks.server.ts', 'utf8')).toMatch(
			/sequence\(\s*securityHeaders,\s*clientAddress,\s*knownRoutes,/
		);
	});

	it('AS41: a real address, or someone signed in, goes on to the app', async () => {
		expect(await (await ask('/login', undefined).reply).text()).toBe('the app');
		expect(await (await ask(null, 'a session').reply).text()).toBe('the app');
	});
});

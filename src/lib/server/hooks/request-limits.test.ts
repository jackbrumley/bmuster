import { globSync } from 'node:fs';
import type { RequestEvent } from '@sveltejs/kit';
import { describe, expect, it } from 'vitest';
import { bodyLimit, bodyLimitOf } from './body-limit.ts';
import { limiterFor, rateLimit } from './rate-limit.ts';

/** Limits on what strangers can send and how often (SPEC-ADMIN-SAFETY part 14). */

const ROUTES = globSync('src/routes/**/{+server.ts,+page.svelte}').map((file) => {
	const route = file
		.replaceAll('\\', '/')
		.replace('src/routes', '')
		.replace(/\/(\+server\.ts|\+page\.svelte)$/, '');
	return route === '' ? '/' : route;
});

type Asked = {
	routeId: string | null;
	method: string;
	headers: Record<string, string>;
	body: ReadableStream<Uint8Array> | string | null;
	address: string;
};

function eventOf(asked: Asked): RequestEvent {
	const init: RequestInit & { duplex: 'half' } = {
		method: asked.method,
		headers: asked.headers,
		body: asked.body,
		duplex: 'half'
	};
	const event: unknown = {
		route: { id: asked.routeId },
		getClientAddress: () => asked.address,
		request: new Request('https://bmuster.test/', init)
	};
	return event as RequestEvent;
}

const LOGIN = { routeId: '/login', method: 'POST', headers: {}, body: null };

function chunks(count: number, size: number): ReadableStream<Uint8Array> {
	let left = count;
	return new ReadableStream({
		pull(controller) {
			if (left === 0) {
				controller.close();
				return;
			}
			left -= 1;
			controller.enqueue(new Uint8Array(size));
		}
	});
}

const readBody: Parameters<typeof bodyLimit>[0]['resolve'] = async (event) =>
	new Response(String((await event.request.arrayBuffer()).byteLength));

describe('AS24: how much one request may send', () => {
	it('AS24: only a piece of a file may be large, and strangers send little', () => {
		const large = ROUTES.filter((route) => bodyLimitOf(route) > 1024 * 1024);
		expect(large.sort()).toEqual([
			'/api/machines/[id]/files/upload',
			'/api/machines/[id]/session-files/send'
		]);
		for (const route of ['/login', '/setup', '/invite/[token]', '/oauth/token', null]) {
			expect(bodyLimitOf(route), String(route)).toBe(64 * 1024);
		}
		expect(bodyLimitOf('/settings')).toBe(1024 * 1024);
	});

	it('AS24: refuses by the length given, before reading, and a length that is no number', async () => {
		for (const length of [String(64 * 1024 + 1), 'plenty']) {
			const event = eventOf({
				...LOGIN,
				headers: { 'content-length': length },
				address: '192.0.2.1'
			});
			const reply = await bodyLimit({ event, resolve: readBody });
			expect(reply.status, length).toBe(413);
		}
	});

	it('AS24: cuts off a body that does not say how long it is', async () => {
		const send = (count: number) =>
			bodyLimit({
				event: eventOf({ ...LOGIN, body: chunks(count, 16 * 1024), address: '192.0.2.1' }),
				resolve: readBody
			});
		expect(await (await send(4)).text()).toBe(String(64 * 1024));
		await expect(async () => {
			await send(5);
		}).rejects.toMatchObject({ status: 413 });
	});
});

describe('AS25: how often one address may ask', () => {
	it('AS25: everything a stranger can post to is limited', () => {
		for (const route of [
			'/login',
			'/login/forgot',
			'/login/two-factor',
			'/login/reset/[token]',
			'/invite/[token]',
			'/setup',
			'/auth/oidc/[id=uuid]/start',
			'/auth/oidc/[id=uuid]/callback',
			'/oauth/token',
			'/oauth/revoke',
			'/mcp',
			'/agent/v1/enrol'
		]) {
			expect(ROUTES, route).toContain(route);
			expect(limiterFor('POST', route), route).toBeDefined();
		}
		// A signed agent request proves its machine, and a fleet can share one address.
		expect(limiterFor('POST', '/agent/v1/check-in')).toBeUndefined();
		expect(limiterFor('GET', '/login')).toBeUndefined();
	});

	it('AS25: refuses past the limit in words, and only that address', async () => {
		const ask = (address: string, headers: Record<string, string>) =>
			rateLimit({
				event: eventOf({ ...LOGIN, routeId: '/login/forgot', headers, address }),
				resolve: () => Promise.resolve(new Response('went ahead'))
			});
		for (let at = 0; at < 10; at += 1) {
			expect((await ask('198.51.100.7', {})).status).toBe(200);
		}
		const refused = await ask('198.51.100.7', { 'x-sveltekit-action': 'true' });
		expect(refused.status).toBe(429);
		expect(await refused.json()).toMatchObject({
			type: 'error',
			error: { message: expect.stringContaining('Too many requests') as unknown }
		});
		expect(await (await ask('198.51.100.7', { accept: 'text/html' })).text()).toContain('Wait');
		expect((await ask('198.51.100.8', {})).status).toBe(200);
	});
});

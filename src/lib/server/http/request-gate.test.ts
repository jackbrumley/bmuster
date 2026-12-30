import { globSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect, type AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { gated, lookAt } from './request-gate.ts';

const PASS = { kind: 'pass' };
const refused = (status: number) => ({ kind: 'refuse', status });

describe('the first look at every request (SPEC-ADMIN-SAFETY part 14)', () => {
	it('AS40: every address BMuster has gets through', () => {
		const routes = globSync('src/routes/**/{+server.ts,+page.svelte}').map((file) =>
			file
				.replaceAll('\\', '/')
				.replace('src/routes', '')
				.replace(/\/(\+server\.ts|\+page\.svelte)$/, '')
				.replace(/\/\([a-z-]+\)/g, '')
				.replace(/\[version\]/g, '0.8.0-test.1')
				.replace(/\[\.*[^\]]+\]/g, 'x'.repeat(64))
		);
		expect(routes.length).toBeGreaterThan(100);
		// Ids and link tokens are shorter than 64 characters, so nothing real is near the limit.
		expect(Math.max(...routes.map((route) => route.length))).toBeLessThan(400);
		for (const route of routes) {
			expect(lookAt('GET', route === '' ? '/' : route), route).toEqual(PASS);
		}
		for (const file of globSync('static/**/*.*')) {
			expect(lookAt('GET', file.replaceAll('\\', '/').replace('static', '')), file).toEqual(PASS);
		}
		for (const url of [
			'/_app/immutable/chunks/BqW3.js',
			'/_app/immutable/assets/0.CqpW1.css',
			`/auth/oidc/x/callback?code=${'a'.repeat(5000)}&state=b`,
			'/api/machines/x/files?path=C%3A%5CUsers%5C..%5C.env.php'
		]) {
			expect(lookAt('GET', url), url).toEqual(PASS);
		}
	});

	it.each([
		'/.env',
		'/api/.env',
		'/.git/config',
		'/%2eaws/credentials',
		'/wp-login.php',
		'/index.php?x=1',
		'/phpmyadmin/',
		'/cgi-bin/luci',
		'/backup.sql',
		'/vendor/phpunit/x'
	])('AS40: %s is not found, without asking the app', (url) => {
		expect(lookAt('GET', url)).toEqual(refused(404));
	});

	it('AS40: long, malformed and odd requests are refused', () => {
		expect(lookAt('GET', `/?q=${'a'.repeat(8192)}`)).toEqual(refused(414));
		expect(lookAt('GET', `/${'a'.repeat(512)}`)).toEqual(refused(414));
		for (const method of ['TRACE', 'CONNECT', 'PROPFIND']) {
			expect(lookAt(method, '/')).toEqual(refused(405));
		}
		for (const url of ['/a/%2e%2e/b', '/../etc', '/a%00b', '/a%5cb', '/%zz', 'http://x/', '*']) {
			expect(lookAt('GET', url), url).toEqual(refused(400));
		}
	});

	it('AS40: a refused request never reaches the app, and the connection closes', async () => {
		let asked = 0;
		const server = createServer(
			gated((_request, response) => {
				asked += 1;
				response.end('app');
			})
		);
		await new Promise<void>((resolve) => {
			server.listen(0, '127.0.0.1', resolve);
		});
		const { port } = server.address() as AddressInfo;
		const send = (line: string) =>
			new Promise<string>((resolve) => {
				const socket = connect(port, '127.0.0.1');
				let answer = '';
				socket.on('data', (data) => {
					answer += data.toString('utf8');
				});
				socket.on('close', () => {
					resolve(answer);
				});
				socket.write(`${line} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
			});
		expect(await send('GET /wp-login.php')).toMatch(/^HTTP\/1\.1 404 [\s\S]*Not found$/);
		expect(asked).toBe(0);
		expect(await send('GET /login')).toMatch(/^HTTP\/1\.1 200 /);
		expect(asked).toBe(1);
		server.close();
	});
});

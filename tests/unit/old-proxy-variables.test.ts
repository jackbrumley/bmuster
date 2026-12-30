import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { dropOldProxyVariables } from '#lib/server/old-proxy-variables.ts';

/** ADDRESS_HEADER and XFF_DEPTH are gone (SPEC-PROXY PX8). */

describe('PX8: the old variables are dropped', () => {
	it('PX8: each one set is removed and named in one line; the other proxy settings stay', () => {
		const environment = {
			ADDRESS_HEADER: 'X-Forwarded-For',
			XFF_DEPTH: '2',
			PROTOCOL_HEADER: 'x-forwarded-proto',
			HOST_HEADER: 'x-forwarded-host'
		};
		const line = dropOldProxyVariables(environment);
		expect(line).toMatch(
			/^BMuster: ADDRESS_HEADER and XFF_DEPTH are no longer used.*Trusted proxies/
		);
		expect(line).not.toContain('\n');
		expect(environment).toEqual({
			PROTOCOL_HEADER: 'x-forwarded-proto',
			HOST_HEADER: 'x-forwarded-host'
		});
	});

	it('PX8: one alone is named alone, and none says nothing', () => {
		expect(dropOldProxyVariables({ XFF_DEPTH: '1' })).toMatch(/^BMuster: XFF_DEPTH is no longer/);
		expect(dropOldProxyVariables({ PORT: '8443' })).toBeUndefined();
	});
});

/**
 * A folder that runs the real server.ts with adapter-node's real request handler, around an app
 * that only answers with the address adapter-node gives it. No build is needed.
 */
function serverFolder(): string {
	const folder = mkdtempSync(join(tmpdir(), 'bmuster-start-up-'));
	const adapter = resolve('node_modules/@sveltejs/adapter-node/src');
	mkdirSync(join(folder, 'build/client'), { recursive: true });
	for (const file of ['handler.js', 'env.js', 'utils.js', 'static.js']) {
		copyFileSync(join(adapter, file), join(folder, 'build', file));
	}
	copyFileSync('server.ts', join(folder, 'server.ts'));
	symlinkSync(resolve('src'), join(folder, 'src'));
	symlinkSync(resolve('node_modules'), join(folder, 'node_modules'));
	writeFileSync(
		join(folder, 'package.json'),
		JSON.stringify({
			type: 'module',
			imports: { '#@sveltejs/adapter-node': './build/app.js', '#lib/*': './src/lib/*' }
		})
	);
	writeFileSync(
		join(folder, 'build/app.js'),
		`import { registerServedCertificate } from '../src/lib/server/tls/served-certificate.ts';
registerServedCertificate({ kind: 'plain' });
export const dir = import.meta.dirname;
export const env_prefix = '';
export const base = '';
export const app_path = '_app';
export const origin = undefined;
export const mime_types = {};
export const assets = { entries: [], aliases: [] };
export const prerendered_assets = assets;
export const server = {
	init: () => Promise.resolve(),
	respond: (_request, { getClientAddress }) => new Response(getClientAddress())
};
`
	);
	return folder;
}

const cleanUp: (() => void)[] = [];
afterEach(() => {
	for (const undo of cleanUp.splice(0).reverse()) undo();
});

function freePort(): Promise<number> {
	return new Promise((done) => {
		const probe = createServer().listen(0, '127.0.0.1', () => {
			const address = probe.address();
			probe.close(() => {
				done(typeof address === 'object' && address !== null ? address.port : 0);
			});
		});
	});
}

/** Starts server.ts with these variables; its log so far, and where it answers. */
async function started(variables: Record<string, string>): Promise<{ log: string; url: string }> {
	const folder = serverFolder();
	cleanUp.push(() => {
		rmSync(folder, { recursive: true, force: true });
	});
	const port = await freePort();
	const child = spawn(process.execPath, ['server.ts'], {
		cwd: folder,
		env: {
			HOST: '127.0.0.1',
			PORT: String(port),
			DATABASE_PATH: ':memory:',
			SECRETS_KEY: Buffer.alloc(32, 1).toString('base64'),
			RELEASES_PATH: 'none',
			...variables
		}
	});
	cleanUp.push(() => {
		child.kill('SIGKILL');
	});
	return new Promise((done, failed) => {
		let log = '';
		const read = (chunk: Buffer): void => {
			log += chunk.toString();
			if (log.includes('listening on')) done({ log, url: `http://127.0.0.1:${String(port)}/` });
		};
		child.stdout.on('data', read);
		child.stderr.on('data', read);
		child.on('exit', () => {
			failed(new Error(`The server stopped: ${log}`));
		});
	});
}

describe('PX8: the server starts with them set', () => {
	it('PX8: says so once, and answers with the connection’s own address, header or not', async () => {
		const { log, url } = await started({ ADDRESS_HEADER: 'X-Forwarded-For', XFF_DEPTH: '2' });
		expect(log.match(/ADDRESS_HEADER/g)).toHaveLength(1);
		// adapter-node throws here when it still reads ADDRESS_HEADER.
		const plain = await fetch(url);
		expect({ status: plain.status, body: await plain.text() }).toEqual({
			status: 200,
			body: '127.0.0.1'
		});
		const forged = await fetch(url, { headers: { 'x-forwarded-for': '6.6.6.6, 7.7.7.7' } });
		expect(await forged.text()).toBe('127.0.0.1');
	});

	it('PX8, AG3: a server without them says nothing about them, and how a proxy must reach it', async () => {
		const { log } = await started({});
		expect(log).not.toContain('ADDRESS_HEADER');
		expect(log).toMatch(/Serving http on port \d+\. .* forward to it with http, not https\./);
	});
});

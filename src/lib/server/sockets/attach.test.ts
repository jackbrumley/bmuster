import { createServer, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { setTimeout } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { attachSocketRoutes } from './attach.ts';
import { defineSocketRoute, type SocketRoute } from './socket-route.ts';

/** What one bad connection can do to everyone else (SPEC-ADMIN-SAFETY part 14): nothing. */

const servers: Server[] = [];
const sockets: Socket[] = [];

afterEach(async () => {
	for (const socket of sockets.splice(0)) socket.destroy();
	for (const server of servers.splice(0)) {
		server.closeAllConnections();
		await new Promise<void>((resolve) => {
			server.close(() => {
				resolve();
			});
		});
	}
});

type Slow = { release: () => void; started: Promise<void>; route: SocketRoute };

/** A route that thinks about each upgrade until told to answer. */
function slowRoute(): Slow {
	const started = Promise.withResolvers<undefined>();
	const gate = Promise.withResolvers<undefined>();
	return {
		release: () => {
			gate.resolve(undefined);
		},
		started: started.promise,
		route: defineSocketRoute<null>({
			path: '/slow',
			async upgrade() {
				started.resolve(undefined);
				await gate.promise;
				return null;
			},
			open: () => undefined,
			message: () => undefined,
			binary: () => undefined,
			close: () => undefined
		})
	};
}

/** Throws at whatever its name says. */
const throwing = defineSocketRoute<null>({
	path: '/throwing',
	upgrade: () => Promise.resolve(null),
	open: () => undefined,
	message(peer, data) {
		if (data === 'echo') {
			peer.send('echo');
			return;
		}
		throw new Error('This message breaks the handler');
	},
	binary() {
		throw new Error('So do bytes');
	},
	close() {
		throw new Error('And closing');
	}
});

async function listening(routes: readonly SocketRoute[]) {
	const server = createServer();
	attachSocketRoutes(server, () => Promise.resolve(routes), 'refuse');
	await new Promise<void>((resolve) => {
		server.listen(0, '127.0.0.1', resolve);
	});
	servers.push(server);
	return { server, port: (server.address() as AddressInfo).port };
}

function rawUpgrade(port: number, path: string, extra: string): Socket {
	const socket = connect(port, '127.0.0.1');
	sockets.push(socket);
	socket.on('error', () => undefined);
	socket.write(
		`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
			`Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n${extra}\r\n`
	);
	return socket;
}

const opened = (port: number, path: string) =>
	new Promise<WebSocket>((resolve, reject) => {
		const socket = new WebSocket(`ws://127.0.0.1:${String(port)}${path}`);
		socket.on('open', () => {
			resolve(socket);
		});
		socket.on('error', reject);
	});

const closedWith = (socket: WebSocket) =>
	new Promise<number>((resolve) => {
		socket.on('close', resolve);
	});

describe('one bad connection never ends the server', () => {
	it('AS20: a client that hangs up rudely during the upgrade', async () => {
		const slow = slowRoute();
		const { server, port } = await listening([slow.route, throwing]);
		const upgraded = new Promise<{ listenerCount: (event: string) => number }>((resolve) => {
			server.on('upgrade', (_request, stream) => {
				resolve(stream);
			});
		});
		const client = rawUpgrade(port, '/slow', '');
		await slow.started;
		// Without a listener, this reset is an uncaught error and the process ends.
		expect((await upgraded).listenerCount('error')).toBeGreaterThan(0);
		client.resetAndDestroy();
		await setTimeout(50);
		slow.release();
		const other = await opened(port, '/throwing');
		other.terminate();
	});

	it("AS20: the dev server's header does not leave a connection open on a real one", async () => {
		const { port } = await listening([throwing]);
		const client = rawUpgrade(port, '/nowhere', 'Sec-WebSocket-Protocol: vite-hmr\r\n');
		const answer = await new Promise<string>((resolve) => {
			client.once('data', (data) => {
				resolve(data.toString('utf8'));
			});
		});
		expect(answer).toContain('HTTP/1.1 404');
	});

	it('AS21: a handler that throws closes that socket only', async () => {
		const { port } = await listening([throwing]);
		const good = await opened(port, '/throwing');
		for (const message of ['break it', Buffer.from([1])]) {
			const bad = await opened(port, '/throwing');
			const closed = closedWith(bad);
			bad.send(message);
			expect(await closed).toBe(1011);
		}
		const echoed = new Promise<string>((resolve) => {
			good.on('message', (data: Buffer) => {
				resolve(data.toString('utf8'));
			});
		});
		good.send('echo');
		expect(await echoed).toBe('echo');
		good.terminate();
	});
});

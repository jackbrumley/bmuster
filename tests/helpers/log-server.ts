import { createSocket } from 'node:dgram';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { createServer as createTlsServer } from 'node:tls';
import { makeSelfSignedCertificate } from '#lib/server/crypto/self-signed-certificate.ts';

/**
 * Log servers for tests, on 127.0.0.1: they take syslog over TCP, TLS or UDP and keep what they
 * got. The stream ones read octet counting only (RFC 6587 3.4.1), as strictly as it is written.
 */
export type LogSink = {
	port: number;
	/** Each message as it came, without its length. */
	messages: string[];
	/** Bytes received in all, whole messages or not. */
	bytes: number;
	connections: number;
	/** Hangs up on everyone connected now, and goes on listening. */
	hangUp: () => void;
	close: () => Promise<void>;
};

/** The JSON of a message. */
export function bodyOf(message: string): Record<string, unknown> {
	return JSON.parse(message.slice(message.indexOf('{'))) as Record<string, unknown>;
}

export const targetsOf = (sink: LogSink): unknown[] =>
	sink.messages.map((message) => bodyOf(message)['target']);

export const LOCAL_NAMES = {
	commonName: 'logs.example.com',
	dnsNames: ['localhost'],
	ipAddresses: ['127.0.0.1']
};

export const certificateFor = (names: typeof LOCAL_NAMES, madeAt = Date.now()) =>
	makeSelfSignedCertificate(names, madeAt);

function takeFrames(sink: LogSink, buffered: string): string {
	let rest = buffered;
	for (;;) {
		const length = /^([1-9]\d*) /.exec(rest);
		if (length === null) {
			if (/^\d*$/.test(rest)) return rest;
			throw new Error(`Not octet counted: ${rest.slice(0, 40)}`);
		}
		const start = length[0].length;
		const end = start + Number(length[1]);
		if (rest.length < end) return rest;
		sink.messages.push(rest.slice(start, end));
		rest = rest.slice(end);
	}
}

/** `port` 0 takes a free one. */
export async function streamSink(
	port: number,
	certificate: { certificatePem: string; privateKeyPem: string } | undefined
): Promise<LogSink> {
	const sockets = new Set<Socket>();
	const hangUp = (): void => {
		for (const socket of sockets) socket.destroy();
	};
	const taken = (socket: Socket): void => {
		sink.connections += 1;
		let buffered = '';
		socket.on('data', (chunk) => {
			sink.bytes += chunk.length;
			buffered = takeFrames(sink, buffered + chunk.toString('latin1'));
		});
	};
	const server: Server =
		certificate === undefined
			? createServer(taken)
			: createTlsServer(
					{ cert: certificate.certificatePem, key: certificate.privateKeyPem },
					taken
				);
	server.on('connection', (socket: Socket) => {
		sockets.add(socket);
		socket.on('close', () => sockets.delete(socket));
		socket.on('error', () => sockets.delete(socket));
	});
	const sink: LogSink = {
		port,
		messages: [],
		bytes: 0,
		connections: 0,
		hangUp,
		close: () =>
			new Promise((resolve) => {
				hangUp();
				server.close(() => {
					resolve();
				});
			})
	};
	await new Promise<void>((resolve) => {
		server.listen(port, '127.0.0.1', resolve);
	});
	sink.port = (server.address() as AddressInfo).port;
	return sink;
}

export async function datagramSink(): Promise<LogSink> {
	const socket = createSocket('udp4');
	const sink: LogSink = {
		port: 0,
		messages: [],
		bytes: 0,
		connections: 0,
		hangUp: () => undefined,
		close: () =>
			new Promise((resolve) => {
				socket.close(resolve);
			})
	};
	socket.on('message', (message) => {
		sink.bytes += message.length;
		sink.messages.push(message.toString('latin1'));
	});
	await new Promise<void>((resolve) => {
		socket.bind(0, '127.0.0.1', resolve);
	});
	sink.port = socket.address().port;
	return sink;
}

import { describe, expect, it } from 'vitest';
import { logForwardingRequestSchema } from './log-forwarding.ts';

/** What the Log forwarding settings accept (SPEC-SECURITY-TAB 7). */

const GOOD = {
	enabled: true,
	host: 'logs.example.com',
	port: 6514,
	transport: 'tls',
	caPem: null
};
const PEM = '-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----';

const problem = (change: object): string | undefined =>
	logForwardingRequestSchema.safeParse({ ...GOOD, ...change }).error?.issues[0]?.message;

describe('the log forwarding settings', () => {
	it.each(['logs.example.com', 'logs', '192.0.2.4', '2001:db8::4', '::1'])(
		'ST13: %s is a log server',
		(host) => {
			expect(logForwardingRequestSchema.parse({ ...GOOD, host: ` ${host} ` }).host).toBe(host);
		}
	);

	it.each(['logs.example.com:6514', 'https://logs.example.com', 'a b', '[::1]'])(
		'ST13: %s is refused',
		(host) => {
			expect(problem({ host })).toMatch(/without a port/);
		}
	);

	it('ST13: needs a server to be on, not to be off', () => {
		expect(problem({ host: '' })).toMatch(/before turning this on/);
		expect(problem({ host: '', enabled: false })).toBeUndefined();
	});

	it.each([0, 65_536, 1.5, Number.NaN])('ST13: %s is not a port', (port) => {
		expect(problem({ port })).toBe('Enter a port from 1 to 65535.');
	});

	it('ST14: keeps the certificates of a pasted text only, and no private key', () => {
		const caPem = `subject=CN=x\n${PEM}\nmore\n${PEM}`;
		expect(logForwardingRequestSchema.parse({ ...GOOD, caPem }).caPem).toBe(`${PEM}\n${PEM}\n`);
		expect(logForwardingRequestSchema.parse({ ...GOOD, caPem: ' ' }).caPem).toBeNull();
		expect(problem({ caPem: 'hello' })).toMatch(/BEGIN CERTIFICATE/);
		expect(problem({ caPem: `${PEM}\n-----BEGIN PRIVATE KEY-----` })).toMatch(/private key/);
	});
});

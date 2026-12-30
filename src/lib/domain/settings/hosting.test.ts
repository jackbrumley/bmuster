import { describe, expect, it } from 'vitest';
import {
	installAddressWarnings,
	localModeAdvice,
	servingChange,
	waitingChange,
	type Hosting
} from './hosting.ts';
import type { LocalTlsStatus } from './local-tls.ts';

const PLAIN: LocalTlsStatus = { on: false, restartNeeded: false, served: { kind: 'none' } };
const LOCAL: LocalTlsStatus = {
	on: true,
	restartNeeded: false,
	served: { kind: 'pin', pin: 'sha256:x', fingerprint: 'AB' }
};
const PROXY = { kind: 'proxy', address: '192.0.2.7' } as const;
const DIRECT = { kind: 'direct', host: '192.168.1.20:8443' } as const;
const COMMANDS = { restart: 'r', status: 's', log: 'l' };
const hosting = (over: Partial<Hosting>): Hosting => ({
	arrival: DIRECT,
	commands: COMMANDS,
	waiting: null,
	...over
});

describe('admin guidance about how the server is reached (SPEC-ADMIN-GUIDANCE)', () => {
	it('AG1: turning it off through a proxy names the proxy, the scheme and the 502', () => {
		const [proxy, machines] = localModeAdvice(false, PROXY);
		expect(proxy).toContain('a proxy at 192.0.2.7, which reaches BMuster over https');
		expect(proxy).toContain('forward with http,');
		expect(proxy).toContain('502 Bad Gateway');
		expect(machines).toContain('may lose contact');
	});

	it('AG1: turning it off without a proxy names the address that stops working', () => {
		expect(localModeAdvice(false, DIRECT)[0]).toContain('directly at 192.168.1.20:8443');
	});

	it('AG1: turning it on speaks of the proxy only when there is one', () => {
		expect(localModeAdvice(true, PROXY)[0]).toContain('forward with https,');
		expect(localModeAdvice(true, DIRECT)).toEqual([]);
	});

	it('AG2: a waiting change follows the setting and what is served', () => {
		expect(servingChange(PLAIN)).toBeNull();
		expect(servingChange({ ...LOCAL, on: false, restartNeeded: true })).toBe('to-http');
		expect(servingChange({ ...PLAIN, on: true, restartNeeded: true })).toBe('to-https');
		expect(servingChange({ ...LOCAL, restartNeeded: true })).toBe('new-certificate');
		expect(waitingChange('to-http', PROXY)).toContain('192.0.2.7 to forward with http.');
		expect(waitingChange('to-https', DIRECT)).not.toContain('proxy');
	});

	it('AG4: warns for this computer’s own name, a proxy in local mode, and a waiting restart', () => {
		for (const origin of ['http://localhost:3000', 'https://127.0.0.1', 'https://[::1]:8443']) {
			expect(installAddressWarnings(origin, hosting({}), PLAIN), origin).toHaveLength(1);
		}
		const at = 'https://bmuster.example';
		expect(installAddressWarnings(at, hosting({ arrival: PROXY }), LOCAL)).toHaveLength(1);
		expect(installAddressWarnings(at, hosting({ waiting: 'to-http' }), PLAIN)).toHaveLength(1);
	});

	it('AG4: says nothing when the address works', () => {
		const at = 'https://bmuster.example';
		expect(installAddressWarnings(at, hosting({ arrival: PROXY }), PLAIN)).toEqual([]);
		expect(installAddressWarnings(at, hosting({}), LOCAL)).toEqual([]);
	});
});

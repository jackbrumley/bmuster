import { globSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { WRONG_DETAILS } from '#lib/server/services/auth/password-sign-in.ts';
import { addTestUser } from '#tests/helpers/people.ts';
import { arriving, type Arrival } from '#tests/helpers/proxied-event.ts';
import { actions } from '../../../routes/login/+page.server.ts';
import { database } from '../database/app-database.ts';
import { listAudit } from '../services/audit/audit.ts';
import { signInClient } from '../services/auth/client.ts';
import { ADDRESS_LIMIT } from '../services/auth/sign-in-limits.ts';
import { saveTrustedProxies, trustedProxies } from '../services/settings/trusted-proxies.ts';

/** Who is asking, through the hook, for everything that asks (SPEC-PROXY PX4). */

const PROXY = '172.18.0.2';
const NOBODY = { user: null, form: {} };

async function trust(proxy: string): Promise<void> {
	const admin = await addTestUser(database, {
		email: `proxy-${crypto.randomUUID()}@example.com`,
		role: 'admin',
		password: null
	});
	saveTrustedProxies(database, admin.id, { kind: 'add', proxy }, () => undefined, Date.now());
}

afterEach(() => {
	for (const proxy of trustedProxies(database)) {
		saveTrustedProxies(database, 'test', { kind: 'remove', proxy }, () => undefined, Date.now());
	}
});

/** Tries a wrong password; the reply, and the address its audit entry has. */
async function wrongPassword(arrival: Arrival) {
	const email = `nobody-${crypto.randomUUID()}@example.com`;
	const form = { email, password: 'not the password' };
	const reply = await arriving(arrival, { user: null, form }, (event) =>
		actions.default(event as Parameters<typeof actions.default>[0])
	);
	const entry = listAudit(database, 50).find(({ target }) => target === email);
	return { message: reply.data.message, ip: entry?.detail['ip'], reason: entry?.detail['reason'] };
}

describe('PX4: one worked-out address for everything', () => {
	it('PX4: the server runs the hook before any that asks for the address, and nothing else reads the header', () => {
		expect(readFileSync('src/hooks.server.ts', 'utf8')).toMatch(
			/sequence\(\s*securityHeaders,\s*clientAddress,/
		);
		const readers = globSync('src/**/*.{ts,svelte}').filter(
			(file) => !file.includes('.test.') && /['"`]x-forwarded-for/i.test(readFileSync(file, 'utf8'))
		);
		// The first look at a request runs before the hooks and works the address out the same way.
		expect(readers.map((file) => file.replaceAll('\\', '/')).sort()).toEqual([
			'src/lib/server/hooks/client-address.ts',
			'src/lib/server/http/request-gate.ts'
		]);
		expect(readFileSync('src/lib/server/services/security/address-guard.ts', 'utf8')).toContain(
			'traceClient(visit.connection, visit.forwardedFor, trustedRanges(database))'
		);
	});

	it('PX4: the event itself carries it, so nothing that asks can miss it', async () => {
		const arrival = { connection: PROXY, forwardedFor: '6.6.6.6, 203.0.113.9' };
		const seen = () =>
			arriving(arrival, NOBODY, (event) => ({
				asked: event.getClientAddress(),
				// SvelteKit gives a `load` function a copy of the event.
				copied: { ...event }.getClientAddress(),
				signIn: signInClient(event).ip
			}));
		expect(await seen()).toEqual({ asked: PROXY, copied: PROXY, signIn: PROXY });
		await trust(PROXY);
		const client = '203.0.113.9';
		expect(await seen()).toEqual({ asked: client, copied: client, signIn: client });
	});

	it('PX4: a direct connection cannot choose the address in the limit or the audit log', async () => {
		await trust(PROXY);
		const attempt = (at: number) =>
			wrongPassword({ connection: '192.0.2.77', forwardedFor: `203.0.113.${String(at)}` });
		for (let at = 0; at < ADDRESS_LIMIT.failures; at += 1) {
			expect(await attempt(at)).toEqual({
				message: WRONG_DETAILS,
				ip: '192.0.2.77',
				reason: 'unknown-email'
			});
		}
		expect(await attempt(200)).toMatchObject({ ip: '192.0.2.77', reason: 'paused-address' });
	});

	it('PX4: behind a trusted proxy each person has a limit of their own', async () => {
		await trust('172.18.0.0/16');
		const attempt = (client: string) =>
			wrongPassword({ connection: PROXY, forwardedFor: `1.1.1.1, ${client}` });
		for (let at = 0; at < ADDRESS_LIMIT.failures; at += 1) {
			await attempt('203.0.113.10');
		}
		expect(await attempt('203.0.113.10')).toMatchObject({
			ip: '203.0.113.10',
			reason: 'paused-address'
		});
		expect(await attempt('203.0.113.11')).toMatchObject({
			ip: '203.0.113.11',
			reason: 'unknown-email'
		});
	});
});

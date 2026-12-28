import { afterEach, describe, expect, it } from 'vitest';
import { database } from '#lib/server/database/app-database.ts';
import {
	saveTrustedProxies,
	trustedProxies
} from '#lib/server/services/settings/trusted-proxies.ts';
import { registerServedCertificate } from '#lib/server/tls/served-certificate.ts';
import { toConsoleUser } from '#lib/server/services/users/users.ts';
import { addTestUser } from '#tests/helpers/people.ts';
import { arriving } from '#tests/helpers/proxied-event.ts';
import { load as layoutLoad } from './+layout.server.ts';
import { load as settingsLoad } from './settings/+page.server.ts';

/** When the console says it is behind a proxy (SPEC-PROXY PX5), and what Settings shows. */

const TRAEFIK = '172.18.0.2';
const NPM = '198.51.100.7';
const CLIENT = '203.0.113.9';

afterEach(() => {
	for (const proxy of trustedProxies(database)) {
		saveTrustedProxies(database, 'test', { kind: 'remove', proxy }, () => undefined, Date.now());
	}
});

async function person(role: 'admin' | 'member') {
	return toConsoleUser(
		await addTestUser(database, {
			email: `notice-${crypto.randomUUID()}@example.com`,
			role,
			password: null
		})
	);
}

async function noticeFor(
	role: 'admin' | 'member',
	forwardedFor: string | null,
	trusted: string[]
): Promise<unknown> {
	const user = await person(role);
	for (const proxy of trusted) {
		saveTrustedProxies(database, user.id, { kind: 'add', proxy }, () => undefined, Date.now());
	}
	const data = await arriving({ connection: TRAEFIK, forwardedFor }, { user, form: {} }, (event) =>
		layoutLoad(event as Parameters<typeof layoutLoad>[0])
	);
	return data?.['unknownProxy'];
}

describe('PX5: the console notices an unknown proxy', () => {
	it('PX5: an admin sees the proxy and the address it would give them', async () => {
		expect(await noticeFor('admin', `6.6.6.6, ${CLIENT}`, [])).toEqual({
			proxy: TRAEFIK,
			client: CLIENT
		});
	});

	it('PX5: a member never does', async () => {
		expect(await noticeFor('member', CLIENT, [])).toBeNull();
	});

	it('PX5: a direct visitor, a trusted proxy and a trusted chain do not', async () => {
		expect(await noticeFor('admin', null, [])).toBeNull();
		expect(await noticeFor('admin', 'junk', [])).toBeNull();
		expect(await noticeFor('admin', CLIENT, [TRAEFIK])).toBeNull();
		expect(await noticeFor('admin', `6.6.6.6, ${CLIENT}, ${NPM}`, [TRAEFIK, NPM])).toBeNull();
	});
});

describe('the Trusted proxies panel', () => {
	it('has the address recorded now, the list, and the next proxy in the chain', async () => {
		registerServedCertificate({ kind: 'plain' });
		const user = await person('admin');
		const shown = async (): Promise<unknown> =>
			(
				await arriving(
					{ connection: TRAEFIK, forwardedFor: `${CLIENT}, ${NPM}` },
					{ user, form: {} },
					(event) => settingsLoad(event as Parameters<typeof settingsLoad>[0])
				)
			)?.['proxies'];
		const trust = (proxy: string) => {
			saveTrustedProxies(database, user.id, { kind: 'add', proxy }, () => undefined, Date.now());
		};
		expect(await shown()).toEqual({
			trusted: [],
			you: { address: TRAEFIK, claim: { kind: 'claimed', address: NPM, by: 'connection' } }
		});
		trust(TRAEFIK);
		expect(await shown()).toEqual({
			trusted: [TRAEFIK],
			you: { address: NPM, claim: { kind: 'claimed', address: CLIENT, by: 'trusted-proxy' } }
		});
		trust(NPM);
		expect(await shown()).toEqual({
			trusted: [TRAEFIK, NPM],
			you: { address: CLIENT, claim: { kind: 'none' } }
		});
	});
});

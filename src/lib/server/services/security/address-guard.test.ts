import { describe, expect, it, vi } from 'vitest';
import type { RefusalKind } from '#lib/domain/security/address-blocking.ts';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import { addTestUser, changedBy, NOW } from '#tests/helpers/people.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { addressBlocks, blockedAttempts, securityAlerts } from '../../database/schema.ts';
import { isFromAnotherSite, type RawVisit } from '../limits/refusals.ts';
import { updateSettingAsSystem } from '../settings/settings.ts';
import { saveTrustedProxies } from '../settings/trusted-proxies.ts';
import { addressGuard, isHarmless, shownPath, type AddressGuard } from './address-guard.ts';
import {
	addressActivity,
	removeAddressRule,
	saveAddressRule,
	unblockAddress
} from './address-rules.ts';

const heard = vi.hoisted(() => vi.fn());
vi.mock('../live/changes.ts', () => ({ announceChange: heard }));

const SCANNER = '203.0.113.9';
const MINUTE = 60_000;

function guarded(mode: 'off' | 'watch' | 'on'): { database: AppDatabase; guard: AddressGuard } {
	vi.useFakeTimers({ now: NOW });
	const database = testDatabase();
	updateSettingAsSystem(database, 'addressBlocking', mode, 'test', NOW);
	return { database, guard: addressGuard(database) };
}

function refuse(guard: AddressGuard, address: string, kind: RefusalKind, times: number): void {
	for (let at = 0; at < times; at += 1) {
		guard.refused({ address, kind, path: '/wp-login.php', harmless: false });
	}
}

const adminSource = (userId: string) => ({ kind: 'user', ...changedBy(userId) }) as const;

const visit = (from: Partial<RawVisit>): RawVisit => ({
	connection: SCANNER,
	forwardedFor: null,
	path: '/login',
	hasSessionCookie: false,
	crossSite: false,
	...from
});

describe('counting refused requests (SPEC-SECURITY-TAB 2)', () => {
	it('ST3: counts each once, by address and kind, an IPv6 one by its /64', () => {
		const { database, guard } = guarded('watch');
		refuse(guard, SCANNER, 'probe', 2);
		refuse(guard, '2001:db8::1', 'too-many', 1);
		refuse(guard, '2001:db8::2', 'too-many', 1);
		guard.tick(NOW);
		refuse(guard, SCANNER, 'probe', 1);
		guard.tick(NOW);
		const seen = addressActivity(database, NOW).attempts.map(({ address, total }) => [
			address,
			total
		]);
		expect(new Map(seen.map(([address, total]) => [address, total]))).toEqual(
			new Map([
				[SCANNER, 3],
				['2001:db8::/64', 2]
			])
		);
	});

	it('ST4: 100,000 refusals from 10,000 addresses write at most 500 lines and lose none', () => {
		const { database, guard } = guarded('watch');
		for (let at = 0; at < 100_000; at += 1) {
			const host = at % 10_000;
			guard.refused({
				address: `198.51.${String(host >> 8)}.${String(host & 255)}`,
				kind: 'unknown-address',
				path: '/x?token=secret',
				harmless: true
			});
		}
		guard.tick(NOW);
		const rows = database.select().from(blockedAttempts).all();
		expect(rows.length).toBeLessThanOrEqual(500);
		expect(rows.reduce((sum, row) => sum + row.count, 0)).toBe(100_000);
		expect(rows.some((row) => row.path.includes('secret'))).toBe(false);
	});

	it('ST4: keeps no query, no secret part of a link and no control character', () => {
		expect(shownPath('/login?code=1234')).toBe('/login');
		for (const start of ['/s/', '/invite/', '/login/reset/']) {
			expect(shownPath(`${start}a-secret-token/more`)).toBe(`${start}…`);
		}
		expect(shownPath('/a\u0000b\u001b[2J')).toBe('/a?b?[2J');
		expect(shownPath(`/${'a'.repeat(400)}`)).toHaveLength(120);
	});
});

describe('blocking (SPEC-SECURITY-TAB 3)', () => {
	it('ST5: blocks at 10 points, longer each time, and forgets after 30 days', () => {
		const { database, guard } = guarded('on');
		let now = NOW;
		for (const minutes of [1, 5, 30]) {
			refuse(guard, SCANNER, 'probe', 2);
			expect(guard.verdict(SCANNER, now)).toBe('none');
			refuse(guard, SCANNER, 'probe', 1);
			guard.tick(now);
			expect(guard.verdict(SCANNER, now + minutes * MINUTE - 1)).toBe('blocked');
			now += minutes * MINUTE;
			vi.setSystemTime(now);
			expect(guard.verdict(SCANNER, now)).toBe('none');
		}
		now += 31 * 24 * 60 * MINUTE;
		vi.setSystemTime(now);
		refuse(guard, SCANNER, 'address-paused', 1);
		expect(guard.verdict(SCANNER, now + MINUTE - 1)).toBe('blocked');
		expect(guard.verdict(SCANNER, now + MINUTE)).toBe('none');
		expect(
			database
				.select()
				.from(addressBlocks)
				.all()
				.every((block) => !block.watched)
		).toBe(true);
	});

	it('ST5: points run out after 10 minutes, and a block survives a restart', () => {
		const { database, guard } = guarded('on');
		refuse(guard, SCANNER, 'probe', 2);
		vi.setSystemTime(NOW + 10 * MINUTE);
		refuse(guard, SCANNER, 'probe', 1);
		expect(guard.verdict(SCANNER, Date.now())).toBe('none');
		refuse(guard, SCANNER, 'address-paused', 1);
		guard.tick(Date.now());
		// Read back from the database, as a new process does.
		guard.tick(Date.now());
		expect(guard.verdict(SCANNER, Date.now())).toBe('blocked');
		expect(addressActivity(database, Date.now()).blocks).toMatchObject([{ address: SCANNER }]);
	});

	it('ST5: Watch only records whom it would block and refuses nobody', () => {
		const { database, guard } = guarded('watch');
		refuse(guard, SCANNER, 'probe', 5);
		guard.tick(NOW);
		expect(guard.verdict(SCANNER, NOW)).toBe('none');
		expect(guard.turnsAway(visit({}))).toBe(false);
		expect(addressActivity(database, NOW).blocks).toMatchObject([
			{ address: SCANNER, watched: true, reason: 'probe' }
		]);
	});

	it('ST6: never this computer, a trusted proxy, an allowed address or an agent', async () => {
		const { database, guard } = guarded('on');
		const admin = await addTestUser(database, {
			email: 'ada@example.com',
			role: 'admin',
			password: null
		});
		saveTrustedProxies(
			database,
			admin.id,
			{ kind: 'add', proxy: '172.18.0.0/16' },
			() => undefined,
			NOW
		);
		saveAddressRule(
			database,
			adminSource(admin.id),
			{ range: '198.51.100.0/24', action: 'allow' },
			NOW
		);
		for (const address of ['127.0.0.1', '::1', '172.18.0.4', '198.51.100.7']) {
			refuse(guard, address, 'address-paused', 3);
			expect(guard.verdict(address, NOW), address).toBe('none');
		}
		refuse(guard, SCANNER, 'address-paused', 1);
		expect(guard.turnsAway(visit({ path: '/agent/v1/check-in' }))).toBe(false);
		expect(guard.turnsAway(visit({}))).toBe(true);
	});

	it('ST7: someone signed in goes on from a blocked address; Always block refuses them', async () => {
		const { database, guard } = guarded('on');
		const admin = await addTestUser(database, {
			email: 'ada@example.com',
			role: 'admin',
			password: null
		});
		refuse(guard, SCANNER, 'address-paused', 1);
		expect(guard.turnsAway(visit({ hasSessionCookie: true }))).toBe(false);
		saveAddressRule(database, adminSource(admin.id), { range: SCANNER, action: 'block' }, NOW);
		expect(guard.turnsAway(visit({ hasSessionCookie: true }))).toBe(true);
		expect(removeAddressRule(database, adminSource(admin.id), SCANNER, NOW).kind).toBe('changed');
		expect(guard.verdict(SCANNER, NOW)).toBe('blocked');
		expect(unblockAddress(database, adminSource(admin.id), SCANNER, NOW).kind).toBe('changed');
		expect(guard.verdict(SCANNER, NOW)).toBe('none');
	});

	it('ST8: a request another website sent earns no points; nor do shared addresses', () => {
		const { guard } = guarded('on');
		for (let at = 0; at < 9; at += 1) {
			guard.rawRefused(visit({ path: '/wp-login.php', crossSite: true }), 'probe');
			guard.rawRefused(visit({ connection: '172.18.0.4', forwardedFor: SCANNER }), 'probe');
		}
		expect(guard.verdict(SCANNER, NOW)).toBe('none');
		expect(guard.verdict('172.18.0.4', NOW)).toBe('none');
		const plain = { crossSite: false, throughUntrustedProxy: false, address: SCANNER };
		expect(isHarmless({ ...plain, path: '/mcp' })).toBe(true);
		expect(isHarmless({ ...plain, path: '/login' })).toBe(false);
		// A forged header from the internet saves nobody.
		expect(isHarmless({ ...plain, throughUntrustedProxy: true, path: '/login' })).toBe(false);
	});

	it('ST6: a proxy nobody trusts yet, that signed-in people come through, is not blocked for all', async () => {
		const { database, guard } = guarded('on');
		guard.signedInThrough(SCANNER);
		refuse(guard, SCANNER, 'address-paused', 3);
		expect(guard.verdict(SCANNER, NOW)).toBe('none');
		const admin = await addTestUser(database, {
			email: 'ada@example.com',
			role: 'admin',
			password: null
		});
		saveAddressRule(database, adminSource(admin.id), { range: SCANNER, action: 'block' }, NOW);
		expect(guard.verdict(SCANNER, NOW)).toBe('always');
	});

	it('ST8: over plain HTTP, the page a request came from tells that another site sent it', () => {
		const at = { host: 'bmuster.test', fetchSite: null, from: null };
		expect(isFromAnotherSite(at)).toBe(false);
		expect(isFromAnotherSite({ ...at, fetchSite: 'cross-site' })).toBe(true);
		expect(isFromAnotherSite({ ...at, from: 'https://elsewhere.test/a' })).toBe(true);
		expect(isFromAnotherSite({ ...at, from: 'null' })).toBe(true);
		expect(isFromAnotherSite({ ...at, from: 'http://bmuster.test/login' })).toBe(false);
	});

	it('LV1: new attempts reach open pages at once, then at most once a minute', () => {
		const { guard } = guarded('watch');
		heard.mockClear();
		const later = (now: number) => {
			refuse(guard, SCANNER, 'too-many', 1);
			guard.tick(now);
		};
		later(NOW);
		expect(heard).toHaveBeenCalledOnce();
		later(NOW + 30_000);
		expect(heard).toHaveBeenCalledOnce();
		later(NOW + MINUTE);
		expect(heard).toHaveBeenCalledTimes(2);
	});

	it('ST9: an admin cannot always block their own address, this computer or a trusted proxy', async () => {
		const { database } = guarded('on');
		const admin = await addTestUser(database, {
			email: 'ada@example.com',
			role: 'admin',
			password: null
		});
		saveTrustedProxies(
			database,
			admin.id,
			{ kind: 'add', proxy: '172.18.0.0/16' },
			() => undefined,
			NOW
		);
		const by = adminSource(admin.id);
		for (const range of [by.ip, '192.0.2.0/24', '127.0.0.1', '172.18.0.4']) {
			expect(saveAddressRule(database, by, { range, action: 'block' }, NOW).kind, range).toBe(
				'refused'
			);
		}
	});

	it('ST5: Off refuses nobody, not even by a rule', async () => {
		const { database, guard } = guarded('on');
		const admin = await addTestUser(database, {
			email: 'ada@example.com',
			role: 'admin',
			password: null
		});
		saveAddressRule(database, adminSource(admin.id), { range: SCANNER, action: 'block' }, NOW);
		updateSettingAsSystem(database, 'addressBlocking', 'off', 'test', NOW);
		guard.tick(NOW);
		expect(guard.verdict(SCANNER, NOW)).toBe('none');
	});
});

describe('alerts about attacks (SPEC-SECURITY-TAB 5)', () => {
	it('ST11: one of a kind an hour, with how many there were since', async () => {
		const { database, guard } = guarded('on');
		await addTestUser(database, { email: 'ada@example.com', role: 'admin', password: null });
		const summaries = () =>
			database
				.select()
				.from(securityAlerts)
				.all()
				.map((row) => row.summary);
		for (const last of [1, 2, 3]) {
			refuse(guard, `203.0.113.${String(last)}`, 'probe', 3);
		}
		guard.tick(NOW);
		expect(summaries()).toEqual([
			'203.0.113.1 is blocked for 1 minute. Reason: tried a scanner path.'
		]);
		vi.setSystemTime(NOW + 61 * MINUTE);
		refuse(guard, '203.0.113.4', 'probe', 3);
		guard.tick(Date.now());
		expect(summaries()).toHaveLength(2);
		expect(summaries().join(' ')).toContain('there were 2 more');
	});

	it('ST11: a burst is told once, and a kind that is off is not told', async () => {
		const { database, guard } = guarded('on');
		await addTestUser(database, { email: 'ada@example.com', role: 'admin', password: null });
		updateSettingAsSystem(database, 'alertAddressBlocked', false, 'test', NOW);
		refuse(guard, SCANNER, 'probe', 600);
		guard.tick(NOW);
		refuse(guard, SCANNER, 'probe', 600);
		guard.tick(NOW);
		expect(database.select().from(securityAlerts).all()).toMatchObject([
			{ summary: 'The server refused 600 requests within 10 minutes.' }
		]);
	});
});

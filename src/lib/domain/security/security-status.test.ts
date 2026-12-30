import { describe, expect, it } from 'vitest';
import { securityStatus, statusSummary, type StatusFacts } from './security-status.ts';

const GOOD: StatusFacts = {
	twoFactorPolicy: 'admins',
	adminsWithoutTwoFactor: [],
	providers: [],
	providerTwoFactor: false,
	email: { kind: 'ready' },
	emailDelivery: { kind: 'working' },
	alertsOff: [],
	addressBlocking: 'on',
	riskyActions: 'on',
	unknownProxy: null,
	backups: { kind: 'fine', newestIso: '2026-11-01T03:00:00.000Z' }
};

const attention = (change: Partial<StatusFacts>) =>
	securityStatus({ ...GOOD, ...change }).filter((item) => item.state === 'attention');

describe('Status on Settings → Security (SPEC-SECURITY-TAB ST2)', () => {
	it('ST2: says so when nothing needs attention', () => {
		expect(attention({})).toEqual([]);
		expect(statusSummary(securityStatus(GOOD))).toBe('Nothing needs attention');
	});

	const faults: { name: string; change: Partial<StatusFacts>; id: string; says: string }[] = [
		{
			name: 'two-factor not required of admins',
			change: { twoFactorPolicy: 'off' },
			id: 'two-factor-required',
			says: 'not required of admins'
		},
		{
			name: 'an admin without two-factor',
			change: { adminsWithoutTwoFactor: ['Ada', 'Sam'] },
			id: 'admins-without-two-factor',
			says: 'Ada, Sam'
		},
		{
			name: 'a provider that is the only check',
			change: { providers: ['Authentik'] },
			id: 'provider-two-factor',
			says: 'Authentik'
		},
		{ name: 'email off', change: { email: { kind: 'off' } }, id: 'email', says: 'in the console' },
		{
			name: 'email half set up',
			change: { email: { kind: 'incomplete', missing: ['Server'] } },
			id: 'email',
			says: 'Missing: Server'
		},
		{
			name: 'email that fails',
			change: { emailDelivery: { kind: 'failed', atIso: '', error: '550 no' } },
			id: 'email',
			says: '550 no'
		},
		{
			name: 'an alert switched off',
			change: { alertsOff: ['Alert: an address is blocked'] },
			id: 'alerts',
			says: 'an address is blocked'
		},
		{
			name: 'a proxy that is not trusted',
			change: { unknownProxy: { proxy: '172.18.0.2', client: '203.0.113.9' } },
			id: 'proxy',
			says: '172.18.0.2'
		},
		{
			name: 'no recent copy',
			change: { backups: { kind: 'missing', newestIso: null, folder: '/data', time: '03:00' } },
			id: 'backups',
			says: '03:00'
		},
		{
			name: 'a failed copy',
			change: {
				backups: {
					kind: 'failed',
					reason: 'disk full',
					atIso: '',
					newestIso: null,
					folder: '/data'
				}
			},
			id: 'backups',
			says: 'disk full'
		},
		{
			name: 'copies turned off',
			change: { backups: { kind: 'off' } },
			id: 'backups',
			says: 'BMUSTER_BACKUP_KEEP'
		},
		{
			name: 'address blocking off',
			change: { addressBlocking: 'off' },
			id: 'address-blocking',
			says: 'off'
		},
		{
			name: 'risky actions off',
			change: { riskyActions: 'off' },
			id: 'risky-actions',
			says: 'not noticed'
		}
	];

	it.each(faults)('ST2: names $name, and only that', ({ change, id, says }) => {
		const found = attention(change);
		expect(found.map((item) => item.id)).toEqual([id]);
		expect(found.map((item) => `${item.title} ${item.detail}`).join()).toContain(says);
	});

	it('ST2: Watch only is not a fault, and says that it is watching', () => {
		const watching = { ...GOOD, addressBlocking: 'watch', riskyActions: 'watch' } as const;
		expect(attention(watching)).toEqual([]);
		expect(
			securityStatus(watching).filter((item) => item.detail.startsWith('Watch only'))
		).toHaveLength(2);
	});

	it('ST2: a provider that also asks for a code is fine, and so is a new server', () => {
		expect(attention({ providers: ['Authentik'], providerTwoFactor: true })).toEqual([]);
		expect(attention({ backups: { kind: 'fine', newestIso: null } })).toEqual([]);
	});

	it('ST2: says nothing about copies where none are made (the dev server)', () => {
		const ids = securityStatus({ ...GOOD, backups: null }).map((item) => item.id);
		expect(ids).not.toContain('backups');
	});

	it('ST2: counts what needs attention, and puts it first', () => {
		const items = securityStatus({ ...GOOD, riskyActions: 'off', addressBlocking: 'off' });
		expect(statusSummary(items)).toBe('2 things need attention');
		expect(items.slice(0, 2).map((item) => item.id)).toEqual(['address-blocking', 'risky-actions']);
	});
});

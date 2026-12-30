import type { LogForwardingView } from '#lib/domain/security/log-forwarding.ts';
import type { RiskRulesView } from '#lib/schemas/risk/risk-rules.ts';
import type { AddressActivity } from '#lib/schemas/security/address-rules.ts';
import { LONG_GROUP, LONG_HOSTNAME, LONG_PERSON, LONG_WORD, NOW } from './long-data.ts';

/** What Settings → Security shows in its panels, with the longest text each one takes. */

const LONG_ADDRESS = '2001:db8:ffff:ffff:ffff:ffff:ffff:fffe';
const ID = '34343434-3434-4434-8434-343434343434';

const addresses: AddressActivity = {
	attempts: [
		{
			address: LONG_ADDRESS,
			together: false,
			total: 12_345,
			lastIso: new Date(NOW - 60_000).toISOString(),
			kinds: [
				{ kind: 'probe', count: 12_000, path: `/${LONG_WORD}` },
				{ kind: 'address-paused', count: 345, path: '/sign-in' }
			]
		}
	],
	blocks: [
		{
			address: LONG_ADDRESS,
			reason: 'probe',
			watched: true,
			untilIso: new Date(NOW + 3_600_000).toISOString()
		}
	],
	rules: [
		{ range: '2001:db8:ffff:ffff:ffff:ffff:ffff:fff0/124', action: 'allow' },
		{ range: '203.0.113.0/24', action: 'block' }
	]
};

const riskRules: RiskRulesView = {
	rules: [
		{
			id: 'reads-secrets',
			name: 'Reads secrets',
			detail: 'It reads saved passwords or keys.',
			level: 'hold',
			added: false,
			matches: 3
		},
		{ id: ID, name: LONG_WORD, detail: LONG_WORD, level: 'watch', added: true, matches: 0 }
	],
	commands: [{ id: ID, name: LONG_GROUP, version: 12, allowed: true }],
	recent: [
		{
			id: ID,
			person: LONG_PERSON,
			rule: LONG_WORD,
			machine: LONG_HOSTNAME,
			way: 'terminal',
			outcome: 'watched',
			atIso: new Date(NOW - 60_000).toISOString()
		}
	]
};

const forwarding: LogForwardingView = {
	enabled: true,
	host: LONG_HOSTNAME,
	port: 6514,
	transport: 'tls',
	caPem: null,
	lastSentAtIso: null,
	lastError: `connect ECONNREFUSED ${LONG_ADDRESS} ${LONG_WORD}`
};

export const SECURITY_PANELS = { now: NOW, addresses, riskRules, forwarding };

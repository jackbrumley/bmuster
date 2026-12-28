import { isIP } from 'node:net';
import { describe, expect, it } from 'vitest';
import { covers, parseRange, rangeText, traceClient, type AddressRange } from './client-address.ts';

const NPM = '198.51.100.7';
const TRAEFIK = '172.18.0.2';
const CLIENT = '203.0.113.9';

function range(text: string): AddressRange {
	const parsed = parseRange(text);
	if (parsed.kind === 'refused') throw new Error(`${text}: ${parsed.reason}`);
	return parsed.range;
}

/** The address recorded for a connection, its header and the trusted proxies. */
function recorded(connection: string, header: string | null, ...trusted: string[]): string {
	return traceClient(connection, header, trusted.map(range)).address;
}

/** An address as BMuster writes it. */
const written = (text: string): string => recorded(text, null);

describe('PX1: with nothing trusted the header changes nothing', () => {
	it.each([null, '', CLIENT, `${CLIENT}, ${NPM}`, '127.0.0.1', '::1', 'unknown', ',,,', 'x'])(
		'PX1: X-Forwarded-For %j',
		(header) => {
			expect(recorded(TRAEFIK, header)).toBe(TRAEFIK);
		}
	);

	it('PX1: nor does it when the connection is not from the proxy that is trusted', () => {
		expect(recorded('192.0.2.66', CLIENT, TRAEFIK)).toBe('192.0.2.66');
		expect(recorded('192.0.2.66', `${CLIENT}, ${TRAEFIK}`, TRAEFIK)).toBe('192.0.2.66');
	});
});

describe('PX2: trusted proxies give the client', () => {
	it('PX2: one proxy', () => {
		expect(recorded(NPM, CLIENT, NPM)).toBe(CLIENT);
	});

	it('PX2: two proxies', () => {
		expect(recorded(TRAEFIK, `${CLIENT}, ${NPM}`, TRAEFIK, NPM)).toBe(CLIENT);
		// The first is not trusted yet: the second proxy is the last known address.
		expect(recorded(TRAEFIK, `${CLIENT}, ${NPM}`, TRAEFIK)).toBe(NPM);
	});

	it('PX2: what a client adds itself, on the left, is ignored', () => {
		expect(recorded(NPM, `10.0.0.1, ${CLIENT}`, NPM)).toBe(CLIENT);
		expect(recorded(NPM, `${NPM}, ${CLIENT}`, NPM)).toBe(CLIENT);
		expect(recorded(TRAEFIK, `1.1.1.1, junk, ${CLIENT}, ${NPM}`, TRAEFIK, NPM)).toBe(CLIENT);
	});
});

describe('PX3: every kind of header follows the same rule and never throws', () => {
	it('PX3: no header, no entries left or junk give the last address reached', () => {
		expect(recorded(NPM, null, NPM)).toBe(NPM);
		expect(recorded(NPM, '', NPM)).toBe(NPM);
		expect(recorded(NPM, `${CLIENT}, junk`, NPM)).toBe(NPM);
		expect(recorded(NPM, `${CLIENT},`, NPM)).toBe(NPM);
		expect(recorded(TRAEFIK, `junk, ${NPM}`, TRAEFIK, NPM)).toBe(NPM);
		expect(recorded(TRAEFIK, NPM, TRAEFIK, NPM)).toBe(NPM);
	});

	it('PX3: IPv6 and ranges', () => {
		expect(recorded('fd00::2', '2001:db8::9', 'fd00::/48')).toBe('2001:db8::9');
		expect(recorded('172.18.3.4', CLIENT, '172.18.0.0/16')).toBe(CLIENT);
		expect(recorded('172.19.3.4', CLIENT, '172.18.0.0/16')).toBe('172.19.3.4');
		expect(recorded('fe80::1%eth0', CLIENT, 'fe80::1')).toBe(CLIENT);
		// An IPv6 range never holds an IPv4 address, nor the other way round.
		expect(recorded('0.0.0.1', CLIENT, '::1')).toBe('0.0.0.1');
		expect(recorded('::1', CLIENT, '0.0.0.1')).toBe('::1');
	});

	it('PX3: an IPv4 address written as IPv6 counts as IPv4, wherever it is', () => {
		expect(recorded('::ffff:198.51.100.7', '::ffff:203.0.113.9', NPM)).toBe(CLIENT);
		expect(recorded(NPM, CLIENT, '::ffff:c633:6407')).toBe(CLIENT);
		expect(recorded('::ffff:198.51.100.7', null)).toBe(NPM);
	});

	it('PX3: ports, brackets and spaces around an entry', () => {
		expect(recorded(NPM, `  ${CLIENT}:51234  `, NPM)).toBe(CLIENT);
		expect(recorded(NPM, '[2001:db8::9]:51234', NPM)).toBe('2001:db8::9');
		expect(recorded(NPM, '[2001:db8::9]', NPM)).toBe('2001:db8::9');
	});

	it.each([
		'unknown',
		'_hidden',
		'for=1.2.3.4',
		'"1.2.3.4"',
		'1.2.3',
		'1.2.3.4.5',
		'1.2.3.256',
		'01.2.3.4',
		'1.2.3.4:',
		'1.2.3.4:port',
		'1.2.3.4:123456',
		'1.2.3.4/32',
		'0x7f000001',
		'2130706433',
		':',
		':::',
		'1::2::3',
		'1:2:3:4:5:6:7',
		'1:2:3:4:5:6:7:8:9',
		'1:2:3:4:5:6:7::8',
		'12345::',
		'::1.2.3',
		'1.2.3.4::',
		'[::1',
		'::1]',
		'[1.2.3.4]:80',
		'[::1]80',
		'<script>',
		'1'.repeat(9_000),
		':'.repeat(9_000)
	])('PX3: %j is not an address', (entry) => {
		expect(recorded(NPM, `${CLIENT}, ${entry}`, NPM)).toBe(NPM);
	});

	it('PX3: a connection with no address of its own is recorded, and the header does not count', () => {
		expect(traceClient(undefined, CLIENT, [range(NPM)])).toEqual({
			address: 'unknown',
			claim: { kind: 'none' }
		});
	});

	it('PX3: reads and writes addresses as Node and browsers do', () => {
		const texts = [
			'::',
			'::1',
			'1::',
			'2001:DB8:0:0:1:0:0:1',
			'2001:db8:0:1:1:1:1:1',
			'fe80:0:0:0:0:0:0:1',
			'1:2:3:4:5:6:7::',
			'::2:3:4:5:6:7:8',
			'64:ff9b::192.0.2.33',
			'1:0:0:2:0:0:0:3'
		];
		// Every way of leaving groups at zero, so each run of zeros is shortened somewhere.
		for (let zeros = 0; zeros < 256; zeros += 1) {
			const groups = Array.from({ length: 8 }, (_, at) =>
				((zeros >> at) & 1) === 1 ? '0' : (at * 4_369 + 160).toString(16)
			);
			texts.push(groups.join(':'));
		}
		for (const text of texts) {
			expect(isIP(text), text).toBe(6);
			expect(`[${written(text)}]`, text).toBe(new URL(`http://[${text}]/`).hostname);
		}
	});
});

describe('what the header claims beyond the address recorded', () => {
	const claim = (connection: string, header: string | null, ...trusted: string[]) =>
		traceClient(connection, header, trusted.map(range)).claim;

	it('names the address that trusting the connection would record', () => {
		const claimed = { kind: 'claimed', address: CLIENT, by: 'connection' };
		expect(claim(NPM, CLIENT)).toEqual(claimed);
		expect(claim(NPM, `1.1.1.1, ${CLIENT}`)).toEqual(claimed);
		// The far proxy was trusted first: trusting this one reaches the client.
		expect(claim(TRAEFIK, `${CLIENT}, ${NPM}`, NPM)).toEqual(claimed);
	});

	it('names the next one in a chain that is trusted so far', () => {
		expect(claim(TRAEFIK, `${CLIENT}, ${NPM}`, TRAEFIK)).toEqual({
			kind: 'claimed',
			address: CLIENT,
			by: 'trusted-proxy'
		});
	});

	it('is nothing with no usable header, or once the chain is trusted', () => {
		expect(claim(NPM, null)).toEqual({ kind: 'none' });
		expect(claim(NPM, 'junk')).toEqual({ kind: 'none' });
		expect(claim(NPM, NPM)).toEqual({ kind: 'none' });
		expect(claim(TRAEFIK, `${CLIENT}, ${NPM}`, TRAEFIK, NPM)).toEqual({ kind: 'none' });
		expect(claim(TRAEFIK, NPM, TRAEFIK, NPM)).toEqual({ kind: 'none' });
	});
});

describe('PX7: ranges', () => {
	it.each([
		['172.18.0.2', '172.18.0.2'],
		['172.18.0.2/32', '172.18.0.2'],
		['172.18.9.9/16', '172.18.0.0/16'],
		['10.1.2.3/25', '10.1.2.0/25'],
		['::ffff:10.1.2.3', '10.1.2.3'],
		['::ffff:10.1.0.0/112', '10.1.0.0/16'],
		['FD00:0::1', 'fd00::1'],
		['fd00:1:2:3::/48', 'fd00:1:2::/48'],
		['fd00::1/128', 'fd00::1']
	])('PX7: %s is kept as %s', (text, kept) => {
		expect(rangeText(range(text))).toBe(kept);
	});

	it.each(['10.0.0.0/15', '0.0.0.0/0', '::/0', 'fd00::/47', '::ffff:0:0/96', '::ffff:0:0/90'])(
		'PX7: %s is too wide',
		(text) => {
			expect(parseRange(text)).toEqual({ kind: 'refused', reason: 'too-wide' });
		}
	);

	it.each([
		'',
		'proxy.example.com',
		'10.0.0.1:80',
		'[::1]',
		'10.0.0.0/33',
		'fd00::/129',
		'10.0.0.0/',
		'10.0.0.0/016',
		'10.0.0.0/-1',
		'10.0.0.0/16/16',
		'10.0.0.0/255.255.0.0',
		'10.0.0.1, 10.0.0.2'
	])('PX7: %j is not an address or a range', (text) => {
		expect(parseRange(text)).toEqual({ kind: 'refused', reason: 'not-an-address' });
	});

	it('PX7: knows when one range holds another', () => {
		expect(covers(range('10.1.0.0/16'), range('10.1.2.3'))).toBe(true);
		expect(covers(range('10.1.0.0/16'), range('10.1.0.0/16'))).toBe(true);
		expect(covers(range('10.1.2.3'), range('10.1.0.0/16'))).toBe(false);
		expect(covers(range('10.1.0.0/16'), range('10.2.0.1'))).toBe(false);
		expect(covers(range('fd00::/48'), range('10.1.0.1'))).toBe(false);
	});
});

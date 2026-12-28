import { describe, expect, it } from 'vitest';
import { addedProxySchema, MOST_PROXIES } from './trusted-proxies.ts';

/** What the schema makes of `text` with `current` already trusted. */
function added(text: string, current: readonly string[] = []) {
	const parsed = addedProxySchema(current).safeParse(text);
	return parsed.success
		? parsed.data
		: { refused: parsed.error.issues.map(({ message }) => message) };
}

const NOT_AN_ADDRESS = {
	refused: ['Type an IP address or a range, such as 172.18.0.2 or 172.18.0.0/16.']
};

describe('PX7: what can be trusted', () => {
	it('PX7: an address or range is kept one way, however it is typed', () => {
		expect(added(' 172.18.0.2 ')).toBe('172.18.0.2');
		expect(added('172.18.5.5/16')).toBe('172.18.0.0/16');
		expect(added('FD00::0:2')).toBe('fd00::2');
	});

	it.each(['', 'proxy.example.com', '10.0.0.1:80', '10.0.0.0/40'])(
		'PX7: %j is refused as not an address',
		(text) => {
			expect(added(text)).toEqual(NOT_AN_ADDRESS);
		}
	);

	it.each(['0.0.0.0/0', '10.0.0.0/8', '::/0'])('PX7: %s is refused as too wide', (text) => {
		expect(added(text)).toEqual({
			refused: ['That range is too wide. Use /16 to /32 for IPv4, or /48 to /128 for IPv6.']
		});
	});

	it('PX7: a duplicate is refused, also when a range already holds it', () => {
		expect(added('::ffff:10.0.0.2', ['10.0.0.2'])).toEqual({
			refused: ['10.0.0.2 is already in the list.']
		});
		expect(added('10.0.0.2', ['192.0.2.1', '10.0.0.0/24'])).toEqual({
			refused: ['10.0.0.0/24 in the list already covers this.']
		});
		expect(added('10.0.0.0/24', ['10.0.0.2'])).toBe('10.0.0.0/24');
	});

	it('PX7: the list has an end, because every request reads it', () => {
		const full = Array.from({ length: MOST_PROXIES }, (_, at) => `10.0.0.${String(at)}`);
		expect(added('192.0.2.1', full)).toEqual({
			refused: ['The list is full. Remove one first, or trust a range.']
		});
	});
});

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkedPackage, debMember, LIBATOMIC } from '../../scripts/release/node-libraries.ts';

/** An `ar` archive, as a .deb is one. */
function ar(members: readonly [string, string][]): Buffer {
	const parts = members.map(([name, text]) => {
		const header = `${name.padEnd(16)}${'0'.padEnd(12)}${'0'.padEnd(6)}${'0'.padEnd(6)}${'100644'.padEnd(8)}${String(text.length).padEnd(10)}\`\n`;
		return header + text + (text.length % 2 === 1 ? '\n' : '');
	});
	return Buffer.from(`!<arch>\n${parts.join('')}`, 'latin1');
}

describe('I18: the library the release carries for Node', () => {
	it('I18: refuses a package that is not the pinned one', () => {
		const bytes = Buffer.from('a package');
		const sha256 = createHash('sha256').update(bytes).digest('hex');
		const wanted = { name: 'x.deb', sha1: '', sha256 };
		expect(checkedPackage(bytes, wanted)).toBe(bytes);
		expect(() => checkedPackage(Buffer.from('another'), wanted)).toThrow('not the pinned');
	});

	it('I18: finds a member of a package after one of odd length', () => {
		const deb = ar([
			['debian-binary', '2.0'],
			['data.tar.xz/', 'files']
		]);
		expect(debMember(deb, 'data.tar.xz').toString()).toBe('files');
		expect(() => debMember(deb, 'control.tar.xz')).toThrow('has no control.tar.xz');
		expect(() => debMember(deb.subarray(0, deb.length - 4), 'data.tar.xz')).toThrow('damaged');
		expect(() => debMember(Buffer.from('<html>'), 'data.tar.xz')).toThrow('not a Debian package');
	});

	it('I18: pins both packages for both Linux builds', () => {
		for (const { library, licence } of Object.values(LIBATOMIC)) {
			for (const wanted of [library, licence]) {
				expect(wanted.sha256).toMatch(/^[0-9a-f]{64}$/);
				expect(wanted.sha1).toMatch(/^[0-9a-f]{40}$/);
			}
		}
	});
});

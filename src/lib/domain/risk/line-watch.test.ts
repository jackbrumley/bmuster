import { describe, expect, it } from 'vitest';
import { createLineWatch } from './line-watch.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('the line at a terminal (SPEC-RISKY-ACTIONS RA6)', () => {
	it('RA6: a typed line, with its mistakes taken back', () => {
		const watch = createLineWatch();
		expect(watch.typed(bytes('cat /etc/shadox'))).toEqual([]);
		expect(watch.typed(bytes('\u007fw\r'))).toEqual(['cat /etc/shadow']);
		expect(watch.typed(bytes('wrong\u0015ls -l\r'))).toEqual(['ls -l']);
	});

	it('RA6: a line from history or Tab is read from the screen', () => {
		const watch = createLineWatch();
		watch.shown(bytes('ada@web:~$ '));
		watch.typed(bytes('\u001b[A'));
		watch.shown(bytes('echo hello'));
		watch.typed(bytes('\u001b[A'));
		watch.shown(bytes('\b\b\b\b\b\b\b\b\b\b\u001b[Kcat /etc/shadow'));
		expect(watch.typed(bytes('\r'))).toEqual(['ada@web:~$ cat /etc/shadow']);
	});

	it('RA6: a Windows console that moves the cursor instead', () => {
		const watch = createLineWatch();
		watch.shown(bytes('\u001b[?25l\u001b[5;1HPS C:\\> \u001b]0;title\u0007\u001b[5;9Hwhoami'));
		watch.shown(bytes('\u001b[5;9Hvssadmin delete shad'));
		watch.shown(bytes('ows\u001b[K'));
		expect(watch.typed(bytes('\r'))).toEqual(['PS C:\\> vssadmin delete shadows']);
	});

	it('RA6: a sequence cut between two pieces, and a pasted block', () => {
		const watch = createLineWatch();
		watch.shown(bytes('$ ab\u001b['));
		watch.shown(bytes('1Dc'));
		expect(watch.typed(bytes('one\rtwo\r'))).toEqual(['one', '$ ac', 'two']);
	});

	it('RA6: titles without an end cost no more than their length, and hide nothing after them', () => {
		const watch = createLineWatch();
		const started = performance.now();
		for (let at = 0; at < 50; at += 1) {
			watch.shown(bytes(`\u001b]${'0'.repeat(1_900)}`.repeat(30)));
		}
		expect(performance.now() - started).toBeLessThan(1_000);
		const other = createLineWatch();
		other.shown(bytes('\u001b]0;never ended\u001b[5;1H$ cat /etc/shadow'));
		expect(other.typed(bytes('\r'))).toEqual(['$ cat /etc/shadow']);
	});

	it('RA6: a flood of output or Enter keys stays small and quick', () => {
		const watch = createLineWatch();
		const started = performance.now();
		watch.shown(bytes('\n'.repeat(200_000)));
		watch.shown(bytes('x'.repeat(500_000)));
		watch.shown(bytes(`\u001b]${'0'.repeat(100_000)}`));
		expect(watch.typed(bytes('ab\r'.repeat(20_000))).length).toBeLessThanOrEqual(51);
		expect(performance.now() - started).toBeLessThan(2_000);
	});
});

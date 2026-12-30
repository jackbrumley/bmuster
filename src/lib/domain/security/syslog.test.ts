import { describe, expect, it } from 'vitest';
import { LOG_TRANSPORTS } from './log-forwarding.ts';
import { framedMessage, type SyslogEntry, type SyslogSource } from './syslog.ts';

/** Syslog messages (SPEC-SECURITY-TAB ST13): RFC 5424 with the framing of each transport. */

const SOURCE: SyslogSource = { hostname: 'console.example.com', processId: '4242' };

const ENTRY: SyslogEntry = {
	id: '11111111-1111-4111-8111-111111111111',
	at: new Date('2026-12-30T01:02:03.004Z'),
	kind: 'sign-in',
	actor: { kind: 'user', id: '22222222-2222-4222-8222-222222222222', name: 'Ada' },
	target: 'ada@example.com',
	machineId: null,
	detail: { ip: '192.0.2.7' }
};

/** RFC 5424 section 6, with nil structured data: every field in its alphabet and length. */
const RFC_5424 =
	/^<(\d{1,3})>1 (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{1,6}Z) ([!-~]{1,255}) ([!-~]{1,48}) ([!-~]{1,128}) ([!-~]{1,32}) - ([ -~]*)$/;

function parsed(message: string) {
	const [, priority, at, hostname, app, processId, messageId, json] = RFC_5424.exec(message) ?? [];
	if (json === undefined) throw new Error(`Not RFC 5424: ${message}`);
	const body: unknown = JSON.parse(json);
	return { priority, at, hostname, app, processId, messageId, body };
}

const datagram = (entry: SyslogEntry, source = SOURCE) => framedMessage(entry, source, 'udp');

describe('ST13: syslog messages', () => {
	it('ST13: is RFC 5424 with the whole entry as JSON', () => {
		expect(parsed(datagram(ENTRY))).toEqual({
			priority: '110',
			at: '2026-12-30T01:02:03.004Z',
			hostname: 'console.example.com',
			app: 'bmuster',
			processId: '4242',
			messageId: 'sign-in',
			body: { ...ENTRY, at: '2026-12-30T01:02:03.004Z' }
		});
	});

	it.each([
		['sign-in-failed', '108'],
		['mcp-client-refused', '108'],
		['risky-action-held', '108'],
		['sign-in', '110'],
		['a-kind-from-a-newer-version', '110']
	])('ST13: %s has priority %s', (kind, priority) => {
		expect(parsed(datagram({ ...ENTRY, kind })).priority).toBe(priority);
	});

	it.each(['tls', 'tcp'] as const)('ST13: %s puts the length in bytes in front', (transport) => {
		const framed = framedMessage({ ...ENTRY, target: 'Zoë 東京' }, SOURCE, transport);
		const space = framed.indexOf(' ');
		const message = framed.slice(space + 1);
		expect(Number(framed.slice(0, space))).toBe(Buffer.byteLength(message, 'utf8'));
		expect(parsed(message).body).toMatchObject({ target: 'Zoë 東京' });
	});

	it.each(LOG_TRANSPORTS)(
		'ST13: control characters cannot start a second message (%s)',
		(transport) => {
			const nasty = 'a\r\n\0<110>1 - - - - - - forged\u0085\u2028\u007f\u202e';
			const framed = framedMessage(
				{
					...ENTRY,
					kind: 'sign-in\n<110>1',
					actor: { kind: 'user', id: 'x', name: nasty },
					target: nasty,
					detail: { [nasty]: nasty }
				},
				{ hostname: `host\n${nasty}`, processId: '1\n2' },
				transport
			);
			expect(framed).toMatch(/^[ -~]+$/);
			expect(parsed(framed.replace(/^\d+ /, '')).body).toMatchObject({
				target: nasty,
				detail: { [nasty]: nasty }
			});
		}
	);

	it('ST13: header fields keep to their lengths, and an empty one is a dash', () => {
		const long = parsed(
			datagram({ ...ENTRY, kind: 'k'.repeat(90) }, { hostname: 'h'.repeat(400), processId: '' })
		);
		expect(long).toMatchObject({
			hostname: 'h'.repeat(255),
			processId: '-',
			messageId: 'k'.repeat(32)
		});
	});

	it.each([
		['tls', 8192],
		['tcp', 8192],
		['udp', 1232]
	] as const)('ST13: %s messages stay within %i bytes and stay valid JSON', (transport, most) => {
		const wide = '\u{1f600}'.repeat(500);
		for (const entry of [
			{ ...ENTRY, detail: { command: 'x'.repeat(100_000), ip: '192.0.2.7' } },
			{
				...ENTRY,
				detail: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`k${i}`, wide]))
			},
			{ ...ENTRY, target: wide, actor: { kind: 'user', id: ENTRY.id, name: wide } as const }
		]) {
			const framed = framedMessage(entry, { ...SOURCE, hostname: 'h'.repeat(255) }, transport);
			const message = framed.replace(/^\d+ /, '');
			expect(message.length).toBeLessThanOrEqual(most);
			expect(parsed(message).body).toMatchObject({ id: ENTRY.id, shortened: true });
			expect(JSON.stringify(parsed(message).body)).not.toMatch(/\\ud/);
		}
	});

	it('ST13: a long detail is cut before the others are dropped', () => {
		const message = datagram({ ...ENTRY, detail: { command: 'x'.repeat(9000), ip: '192.0.2.7' } });
		expect(parsed(message).body).toMatchObject({
			detail: { command: 'x'.repeat(256), ip: '192.0.2.7' }
		});
	});
});

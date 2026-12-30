import type { AuditKind } from '../activity/activity.ts';
import type { LogTransport } from './log-forwarding.ts';

/**
 * Audit entries as syslog messages (SPEC-SECURITY-TAB 7): the RFC 5424 format, framed for each
 * transport. A whole message is printable ASCII on one line, because the JSON writes every other
 * character as `\uXXXX`. So no text in an entry can end a message or start a second one, a
 * character is a byte, and no byte order mark is needed (RFC 5424 asks for one before UTF-8, and
 * it breaks many log servers' JSON parsers).
 */

/** The fields every message carries as JSON; `kind` is the entry's kind. */
export type SyslogEntry = {
	id: string;
	at: Date;
	kind: string;
	actor: { kind: 'system' } | { kind: 'user'; id: string; name: string };
	target: string;
	machineId: string | null;
	detail: Record<string, string>;
};

/** Who is sending: this computer's name and the server's process id. */
export type SyslogSource = { hostname: string; processId: string };

/**
 * "Log audit" (RFC 5424 table 1), which is what these are. The local0 to local7 facilities have
 * no meaning of their own and are what routers and firewalls send as, so a log server could not
 * tell BMuster's entries from theirs by facility.
 */
const FACILITY = 13;
const WARNING = 4;
const INFORMATIONAL = 6;

/** Something was refused, failed or cut off: what someone watching the log wants to see first. */
const WARNING_KINDS: ReadonlySet<string> = new Set<AuditKind>([
	'sign-in-failed',
	'provider-link-refused',
	'local-wrong-code',
	'local-locked-out',
	'local-move-failed',
	'local-events-dropped',
	'support-code-scam-stop',
	'agent-update-refused',
	'agent-update-rolled-back',
	'email-failed',
	'mcp-client-refused',
	'mcp-refresh-refused',
	'mcp-kill-switch',
	'new-device',
	'account-paused',
	'risky-action-noticed',
	'risky-action-held',
	'risky-action-denied'
]);

/**
 * The longest message for each transport. 8192 bytes is what a receiver should accept (RFC 5425
 * 4.3.1), and rsyslog's own limit. 1232 bytes is the most a datagram carries over any IPv6 path
 * without being split, and a split datagram is lost when one part is.
 */
const MOST_BYTES: Record<LogTransport, number> = { tls: 8192, tcp: 8192, udp: 1232 };

const APP_NAME = 'bmuster';

/** A header field: printable ASCII without spaces, never empty, no longer than RFC 5424 allows. */
function headerField(text: string, most: number): string {
	const cleaned = text.replace(/[^\x21-\x7e]/g, '?').slice(0, most);
	return cleaned === '' ? '-' : cleaned;
}

function asciiJson(value: unknown): string {
	return JSON.stringify(value).replace(
		/[^\x20-\x7e]/g,
		(unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`
	);
}

/** The first characters of a text, never half of one. */
function cut(text: string, most: number): string {
	return Array.from(text.slice(0, most * 2).toWellFormed())
		.slice(0, most)
		.join('');
}

function withDetailCut(entry: SyslogEntry, most: number): object {
	const detail = Object.fromEntries(
		Object.entries(entry.detail).map(([key, value]) => [key, cut(value, most)])
	);
	return { ...entry, detail, shortened: true };
}

/** Without its detail, and with the texts people choose cut: fits every transport. */
function bareEntry(entry: SyslogEntry, most: number): object {
	const { id, at, kind, actor, target, machineId } = entry;
	return {
		id,
		at,
		kind,
		actor: actor.kind === 'system' ? actor : { ...actor, name: cut(actor.name, most) },
		target: cut(target, most),
		machineId,
		shortened: true
	};
}

/** The entry as JSON in at most `most` bytes: whole if it fits, else with less and less detail. */
function entryJson(entry: SyslogEntry, most: number): string {
	const whole = asciiJson(entry);
	if (whole.length <= most) {
		return whole;
	}
	const shorter = [
		...[1024, 256, 64].map((length) => () => withDetailCut(entry, length)),
		() => bareEntry(entry, 200)
	];
	for (const make of shorter) {
		const json = asciiJson(make());
		if (json.length <= most) {
			return json;
		}
	}
	return asciiJson(bareEntry(entry, 16));
}

/** One message as RFC 5424 has it, without framing. */
function syslogMessage(entry: SyslogEntry, source: SyslogSource, most: number): string {
	const severity = WARNING_KINDS.has(entry.kind) ? WARNING : INFORMATIONAL;
	const header = [
		`<${FACILITY * 8 + severity}>1`,
		entry.at.toISOString(),
		headerField(source.hostname, 255),
		APP_NAME,
		headerField(source.processId, 128),
		headerField(entry.kind, 32),
		// No structured data: everything is in the JSON.
		'-'
	].join(' ');
	return `${header} ${entryJson(entry, most - header.length - 1)}`;
}

/**
 * One message ready to send. TLS (RFC 5425) and TCP (RFC 6587 3.4.1) put its length in front, so
 * the receiver never looks for an end inside it; over UDP (RFC 5426) a datagram is one message.
 */
export function framedMessage(
	entry: SyslogEntry,
	source: SyslogSource,
	transport: LogTransport
): string {
	const message = syslogMessage(entry, source, MOST_BYTES[transport]);
	switch (transport) {
		case 'tls':
		case 'tcp':
			return `${message.length} ${message}`;
		case 'udp':
			return message;
	}
}

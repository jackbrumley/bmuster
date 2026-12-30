/** Log forwarding (SPEC-SECURITY-TAB 7) as the audit log, alerts and Settings name it. */
export const LOG_FORWARDING_LABEL = 'Log forwarding';

export const LOG_TRANSPORTS = ['tls', 'tcp', 'udp'] as const;

export type LogTransport = (typeof LOG_TRANSPORTS)[number];

/** Where a log server usually listens; 6514 is the registered port for TLS (RFC 5425). */
export const USUAL_LOG_PORT: Record<LogTransport, number> = { tls: 6514, tcp: 514, udp: 514 };

/** What the Log forwarding panel shows: the saved settings and how the last try went. */
export type LogForwardingView = {
	enabled: boolean;
	host: string;
	port: number;
	transport: LogTransport;
	/** The private authority to trust for TLS; null for the public ones. */
	caPem: string | null;
	lastSentAtIso: string | null;
	/** Why the last try failed; null after one that worked, or before the first. */
	lastError: string | null;
};

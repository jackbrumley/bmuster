import { z } from 'zod';
import { LOG_TRANSPORTS, type LogForwardingView } from '#lib/domain/security/log-forwarding.ts';

const HOST = 'Enter a host name or address without a port, such as logs.example.com.';

/** A name, an IPv4 address, or an IPv6 one without brackets; "name:514" has one colon only. */
const hostSchema = z
	.string()
	.trim()
	.max(253, HOST)
	.regex(/^[A-Za-z0-9._-]*$|^[0-9A-Fa-f]*:[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*$/, HOST);

const PEM_CERTIFICATE = /-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----/g;

/** The certificates in a pasted PEM text, without what is around them; null when it is empty. */
const caPemSchema = z
	.string()
	.max(65_536, 'That is too long. Paste only the authority’s certificate.')
	.nullable()
	.transform((text, context) => {
		if (text === null || text.trim() === '') {
			return null;
		}
		if (text.includes('PRIVATE KEY')) {
			context.addIssue({
				code: 'custom',
				message: 'That holds a private key, which must stay secret. Paste only the certificate.'
			});
			return z.NEVER;
		}
		const certificates = text.match(PEM_CERTIFICATE);
		if (certificates === null) {
			context.addIssue({
				code: 'custom',
				message: 'Paste a certificate in PEM form: it starts with -----BEGIN CERTIFICATE-----.'
			});
			return z.NEVER;
		}
		return `${certificates.join('\n')}\n`;
	});

const PORT = 'Enter a port from 1 to 65535.';

/** PUT /api/settings/log-forwarding: every setting at once. */
export const logForwardingRequestSchema = z
	.object({
		enabled: z.boolean(),
		host: hostSchema,
		port: z.int(PORT).min(1, PORT).max(65_535, PORT),
		transport: z.enum(LOG_TRANSPORTS),
		caPem: caPemSchema
	})
	.superRefine((settings, context) => {
		if (settings.enabled && settings.host === '') {
			context.addIssue({
				code: 'custom',
				path: ['host'],
				message: 'Enter the log server before turning this on.'
			});
		}
	});

export type LogForwardingRequest = z.infer<typeof logForwardingRequestSchema>;

const viewSchema: z.ZodType<LogForwardingView> = z.object({
	enabled: z.boolean(),
	host: z.string(),
	port: z.int(),
	transport: z.enum(LOG_TRANSPORTS),
	caPem: z.string().nullable(),
	lastSentAtIso: z.string().nullable(),
	lastError: z.string().nullable()
});

/** What GET and PUT /api/settings/log-forwarding answer. */
export const logForwardingReplySchema = z.object({ forwarding: viewSchema });

/** POST /api/settings/log-forwarding/test: one message with the saved settings. */
export const logForwardingTestReplySchema = z.object({
	result: z.discriminatedUnion('kind', [
		z.object({ kind: z.literal('sent') }),
		z.object({ kind: z.literal('failed'), error: z.string() })
	])
});

export type LogForwardingTestResult = z.infer<typeof logForwardingTestReplySchema>['result'];

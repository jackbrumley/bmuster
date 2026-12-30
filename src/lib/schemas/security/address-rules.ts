import { z } from 'zod';
import { REFUSAL_KINDS } from '#lib/domain/security/address-blocking.ts';
import { parseRange, rangeText } from '#lib/domain/settings/client-address.ts';

/** Requests and replies about addresses on Settings → Security (SPEC-SECURITY-TAB 2 and 3). */

/** An address or range as someone types it, written one way. */
export const addressRangeSchema = z
	.string()
	.trim()
	.max(100)
	.transform((text, context) => {
		const parsed = parseRange(text);
		if (parsed.kind === 'range') {
			return rangeText(parsed.range);
		}
		context.addIssue({
			code: 'custom',
			message:
				parsed.reason === 'too-wide'
					? 'That range is too wide. The widest is /16, or /48 for IPv6.'
					: 'Type an address such as 203.0.113.5, or a range such as 203.0.113.0/24.'
		});
		return z.NEVER;
	});

export const addressRuleRequestSchema = z.object({
	range: addressRangeSchema,
	action: z.enum(['allow', 'block'])
});

export const addressRequestSchema = z.object({ range: addressRangeSchema });

const refusalKindSchema = z.enum(REFUSAL_KINDS);

export const addressActivitySchema = z.object({
	/** Addresses that were refused in the last 7 days, the latest first. */
	attempts: z.array(
		z.object({
			address: z.string(),
			/** Counted together, so there is no one address to block. */
			together: z.boolean(),
			total: z.number(),
			lastIso: z.string(),
			kinds: z.array(z.object({ kind: refusalKindSchema, count: z.number(), path: z.string() }))
		})
	),
	/** Blocks that still run. */
	blocks: z.array(
		z.object({
			address: z.string(),
			reason: refusalKindSchema,
			watched: z.boolean(),
			untilIso: z.string()
		})
	),
	rules: z.array(z.object({ range: z.string(), action: z.enum(['allow', 'block']) }))
});

export type AddressActivity = z.infer<typeof addressActivitySchema>;
export type AddressRuleRequest = z.infer<typeof addressRuleRequestSchema>;

import { z } from 'zod';
import { covers, parseRange, rangeText } from '#lib/domain/settings/client-address.ts';

/** Every request is checked against the whole list. */
export const MOST_PROXIES = 50;

/**
 * An address or range to add to the proxies trusted now (SPEC-PROXY PX7), kept the way BMuster
 * writes it. The form and the server use this one schema; the server with its own list.
 */
export function addedProxySchema(current: readonly string[]): z.ZodType<string> {
	return z.string().transform((text, context) => {
		const refuse = (message: string): never => {
			context.addIssue({ code: 'custom', message });
			return z.NEVER;
		};
		const parsed = parseRange(text);
		if (parsed.kind === 'refused') {
			switch (parsed.reason) {
				case 'not-an-address':
					return refuse('Type an IP address or a range, such as 172.18.0.2 or 172.18.0.0/16.');
				case 'too-wide':
					return refuse(
						'That range is too wide. Use /16 to /32 for IPv4, or /48 to /128 for IPv6.'
					);
			}
		}
		const added = rangeText(parsed.range);
		const holder = current.find((entry) => {
			const known = parseRange(entry);
			return known.kind === 'range' && covers(known.range, parsed.range);
		});
		if (holder !== undefined) {
			return refuse(
				holder === added
					? `${added} is already in the list.`
					: `${holder} in the list already covers this.`
			);
		}
		if (current.length >= MOST_PROXIES) {
			return refuse('The list is full. Remove one first, or trust a range.');
		}
		return added;
	});
}

/** POST and DELETE /api/settings/trusted-proxies: one entry; `addedProxySchema` checks a new one. */
export const trustedProxyRequestSchema = z.object({ proxy: z.string().max(100) });

export const trustedProxiesReplySchema = z.object({ proxies: z.array(z.string()) });

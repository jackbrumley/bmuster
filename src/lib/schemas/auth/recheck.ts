import { z } from 'zod';
import type { RecheckNeeded } from '#lib/domain/auth/sign-in-check.ts';

/**
 * The recent sign-in check's answer in a request (SPEC-COMMANDS C10, SPEC-TWO-FACTOR 2.7):
 * nothing while the sign-in is recent, else the password, or an authenticator code when
 * two-factor is on.
 */
export const recheckSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('none') }),
	z.object({ kind: z.literal('password'), password: z.string().min(1).max(1024) }),
	z.object({ kind: z.literal('code'), code: z.string().min(1).max(64) })
]);

export type RecheckRequest = z.infer<typeof recheckSchema>;

/** What a request that needs the check carries beside its own fields. */
export const withRecheckSchema = z.object({ recheck: recheckSchema });

export const recheckReplySchema = z.object({ confirmed: z.literal(true) });

/** A refusal that asks the person to prove it is them (SPEC-RECHECK A5). */
export const recheckRefusalSchema = z.object({
	message: z.string(),
	recheck: z.object({
		ask: z.enum(['password', 'code', 'sign-in-again']),
		answer: z.enum(['first', 'with-request'])
	}) satisfies z.ZodType<RecheckNeeded>
});

import { z } from 'zod';
import { recheckSchema } from './recheck.ts';

/** POST /api/account/providers/<id>/link: the recent sign-in check's answer (SPEC-PHONE-SESSIONS part G). */
export const linkProviderRequestSchema = z.object({ recheck: recheckSchema });

/** Where the browser goes next: the provider's own sign-in page. */
export const linkProviderReplySchema = z.object({
	authorizationUrl: z.url({ protocol: /^https$/ })
});

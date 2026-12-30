import { z } from 'zod';

/** GET and POST /api/live/session: the person is still signed in. */
export const liveSessionReplySchema = z.object({ kind: z.literal('signed-in') });

import { z } from 'zod';

/** POST /api/security-alerts/dismiss: everything up to the newest alert that was on the screen. */
export const dismissAlertsRequestSchema = z.object({ upToIso: z.iso.datetime() });

export const alertsDismissedReplySchema = z.object({ dismissed: z.literal(true) });

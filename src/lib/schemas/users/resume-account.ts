import { z } from 'zod';

/** Why an admin lets a paused account work again (SPEC-RISKY-ACTIONS "Lifting it"). */
export const resumeAccountRequestSchema = z.object({
	note: z
		.string()
		.trim()
		.min(1, 'Say what you found. It goes to Activity.')
		.max(500, 'Keep it to 500 characters.')
});

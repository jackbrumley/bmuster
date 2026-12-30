import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { AI_REACHES, type AiReach } from '#lib/domain/mcp/mcp.ts';
import { settings } from '../../database/schema.ts';
import type { Queryable } from '../../database/connection.ts';

/**
 * What AI assistants may reach (SPEC-MCP M58–M62): kept beside the access check, which reads it on
 * every AI permission. Changed only through mcp-settings.ts, which audits it. Until an admin
 * chooses, only the machines access rules open to AI.
 */
export const AI_REACH_KEY = 'mcp.reach';

const reachSchema = z.enum(AI_REACHES);

export function readAiReach(database: Queryable): AiReach {
	const row = database.select().from(settings).where(eq(settings.key, AI_REACH_KEY)).get();
	return row === undefined ? 'rules' : reachSchema.parse(JSON.parse(row.value));
}

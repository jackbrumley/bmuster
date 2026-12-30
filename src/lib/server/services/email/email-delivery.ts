import { and, desc, eq, gte, isNotNull } from 'drizzle-orm';
import type { EmailDelivery } from '#lib/domain/settings/email-settings-definitions.ts';
import type { Queryable } from '../../database/connection.ts';
import { emailMessages } from '../../database/schema.ts';
import { deliverySettingsChangedAt } from '../settings/email-settings.ts';
import { retryDelayMs } from './email-queue.ts';

/**
 * Whether email has worked with the settings as they are now (SPEC-ADMIN-SAFETY part 5): the
 * result of the last email tried since they changed, the test email included.
 */
export function emailDelivery(database: Queryable): EmailDelivery {
	const since = deliverySettingsChangedAt(database);
	const finished = database
		.select()
		.from(emailMessages)
		.where(gte(emailMessages.finishedAt, since))
		.orderBy(desc(emailMessages.finishedAt))
		.limit(1)
		.get();
	const last =
		finished === undefined || finished.finishedAt === null
			? undefined
			: { at: finished.finishedAt.getTime(), error: finished.lastError };
	// Waiting for another try after a failed one: the try was `retryDelayMs` before the next.
	const waiting = database
		.select()
		.from(emailMessages)
		.where(and(eq(emailMessages.status, 'queued'), isNotNull(emailMessages.lastError)))
		.all()
		.map((row) => ({
			at: row.nextAttemptAt.getTime() - retryDelayMs(row.attempts),
			error: row.lastError
		}))
		.filter((attempt) => attempt.at >= since.getTime());
	const newest = [...waiting, ...(last === undefined ? [] : [last])].reduce<
		(typeof waiting)[number] | undefined
	>((best, attempt) => (best === undefined || attempt.at > best.at ? attempt : best), undefined);
	if (newest === undefined) {
		return { kind: 'untested' };
	}
	return newest.error === null
		? { kind: 'working' }
		: { kind: 'failed', atIso: new Date(newest.at).toISOString(), error: newest.error };
}

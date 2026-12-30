import { asc, gt, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Queryable } from '../../database/connection.ts';
import { auditEntries } from '../../database/schema.ts';

/**
 * The audit log in the order it was written, for a reader that keeps its place (SPEC-SECURITY-TAB
 * 7). The place is SQLite's own rowid: `at` can repeat, and goes back when the clock does.
 *
 * A new row gets the highest rowid plus one, and only one write runs at a time, so an entry never
 * appears behind a place already read. That holds while nothing deletes audit entries, and nothing
 * does. Deleting old ones would keep it too, as long as the newest row stays and the file is not
 * rebuilt with VACUUM, which may number the rows again.
 */
const rowid = sql<number>`rowid`;

export type AuditPlaced = {
	position: number;
	id: string;
	at: Date;
	actorUserId: string | null;
	/** Not checked against the kinds this version knows: one it does not know still counts. */
	kind: string;
	target: string;
	machineId: string | null;
	detail: Record<string, string>;
};

const detailSchema = z.record(z.string(), z.string());

/** A detail that cannot be read is passed on as its text, so one bad row never stops the reader. */
function readDetail(json: string): Record<string, string> {
	try {
		return detailSchema.parse(JSON.parse(json));
	} catch {
		return { unreadable: json };
	}
}

/** The entries after a place, oldest first. */
export function auditAfter(database: Queryable, position: number, limit: number): AuditPlaced[] {
	return database
		.select({
			position: rowid,
			id: auditEntries.id,
			at: auditEntries.at,
			actorUserId: auditEntries.actorUserId,
			kind: auditEntries.kind,
			target: auditEntries.target,
			machineId: auditEntries.machineId,
			detail: auditEntries.detail
		})
		.from(auditEntries)
		.where(gt(rowid, position))
		.orderBy(asc(rowid))
		.limit(limit)
		.all()
		.map((row) => ({ ...row, detail: readDetail(row.detail) }));
}

/** The place of the newest entry; 0 when there is none. */
export function newestAuditPosition(database: Queryable): number {
	const row = database
		.select({ newest: sql<number | null>`max(rowid)` })
		.from(auditEntries)
		.get();
	return row?.newest ?? 0;
}

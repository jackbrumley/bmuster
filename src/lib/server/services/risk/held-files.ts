import { and, desc, eq, gt, inArray, lte } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import {
	ASSISTANT_RUN_LIMITS,
	withMarkedDirections,
	type HeldFileSummary
} from '#lib/domain/commands/assistant-runs.ts';
import type { OsFamily } from '#lib/domain/machines/machine.ts';
import { matchFileAction, type FileRiskAction } from '#lib/domain/risk/file-rules.ts';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import type { AppDatabase, Queryable } from '../../database/connection.ts';
import { heldFileActions, machines, users } from '../../database/schema.ts';
import { visibleMachineIds } from '../access/access.ts';
import { recordAudit } from '../audit/audit.ts';
import { countingMatches, ruleText } from './risk-rules.ts';
import { check, pauseIfTooRisky, recordRisk, riskMode, settleRisk } from './risk.ts';
import { mayDecideHeld } from './second-admin.ts';

/**
 * File actions a risky-action rule holds (SPEC-RISKY-ACTIONS RA5): **security work**. Nothing
 * reaches the machine. An approval lets the person do exactly that one thing once: the digest
 * ties the two together. What the approver reads is wiped as soon as it is decided.
 */

/** How long an approval can be used. */
const USE_WITHIN_MS = 30 * 60_000;

export type FileStep = {
	action: FileRiskAction['action'];
	/** Every path it touches: a rename has two. */
	paths: readonly string[];
	/** What the approver reads. */
	description: string;
	/** Anything else that makes it this very action, such as an upload's size. */
	exactly: string;
	/** False for a step that comes again, such as the start of an upload, so it is told of once. */
	records: boolean;
	/** Whether this is the step that does it, which uses the approval up. */
	uses: boolean;
};

type Asking = {
	database: AppDatabase;
	user: ConsoleUser;
	machine: { id: string; name: string; osFamily: OsFamily };
	ip: string;
	now: number;
};

const digestOf = (step: FileStep): string =>
	createHash('sha256')
		.update(JSON.stringify([step.action, step.paths, step.exactly]), 'utf8')
		.digest('hex');

/** A rename's old and new path belong together; anything else is one path at a time. */
function pathsOf({ action, paths }: FileStep): { path: string; newPath: string | null }[] {
	const [path, newPath] = paths;
	return action === 'rename' && path !== undefined && newPath !== undefined
		? [{ path, newPath }]
		: paths.map((each) => ({ path: each, newPath: null }));
}

const waitingText = (rule: { name: string; reason: string }): string =>
	`Held by the rule “${rule.name}”. ${rule.reason} Another admin has to approve it on the Approvals page. Do it again once they have.`;

/** Why this file action may not go ahead now; undefined when it may. */
export function fileActionRefusal(asking: Asking, step: FileStep): string | undefined {
	const { database, user, machine, ip, now } = asking;
	const mode = riskMode(database);
	if (mode === 'off' || (mode === 'watch' && !step.records)) {
		return undefined;
	}
	const found = check(database, () =>
		countingMatches(
			database,
			pathsOf(step).flatMap((paths) =>
				matchFileAction({ action: step.action, ...paths, osFamily: machine.osFamily })
			),
			step.paths
		)
	);
	if (found.kind === 'clear') {
		return undefined;
	}
	const id = crypto.randomUUID();
	const digest = digestOf(step);
	if (found.kind === 'held') {
		const earlier = database
			.select()
			.from(heldFileActions)
			.where(
				and(
					eq(heldFileActions.userId, user.id),
					eq(heldFileActions.machineId, machine.id),
					eq(heldFileActions.digest, digest),
					inArray(heldFileActions.status, ['pending', 'approved']),
					gt(heldFileActions.expiresAt, new Date(now))
				)
			)
			.orderBy(desc(heldFileActions.createdAt))
			.get();
		if (earlier?.status === 'pending') {
			return waitingText(found.rule);
		}
		if (earlier !== undefined) {
			return step.uses && !useUp(database, earlier.id) ? waitingText(found.rule) : undefined;
		}
	} else if (!step.records) {
		return undefined;
	}
	database.transaction((transaction) => {
		if (found.kind === 'held') {
			transaction
				.insert(heldFileActions)
				.values({
					id,
					userId: user.id,
					machineId: machine.id,
					rule: found.rule.id,
					description: withMarkedDirections(step.description),
					digest,
					status: 'pending',
					createdAt: new Date(now),
					expiresAt: new Date(now + ASSISTANT_RUN_LIMITS.expiresMs)
				})
				.run();
		}
		recordRisk(
			transaction,
			found,
			{ id, userId: user.id, way: 'file', machines: [machine], ip },
			now
		);
	});
	pauseIfTooRisky(database, user.id, ip, now);
	return found.kind === 'held' ? waitingText(found.rule) : undefined;
}

/** One conditional write, so two requests at once cannot both use one approval. */
function useUp(database: Queryable, id: string): boolean {
	return (
		database
			.update(heldFileActions)
			.set({ status: 'used' })
			.where(and(eq(heldFileActions.id, id), eq(heldFileActions.status, 'approved')))
			.run().changes === 1
	);
}

/** Requests nobody decided on in time, and approvals nobody used. */
export function lateFileActions(database: Queryable, now: number): Row[] {
	return database
		.select()
		.from(heldFileActions)
		.where(
			and(
				inArray(heldFileActions.status, ['pending', 'approved']),
				lte(heldFileActions.expiresAt, new Date(now))
			)
		)
		.all();
}

/** What a person asked for that still waits, or was approved and not done yet. */
export function openFileActionsOf(database: Queryable, userId: string): Row[] {
	return database
		.select()
		.from(heldFileActions)
		.where(
			and(
				eq(heldFileActions.userId, userId),
				inArray(heldFileActions.status, ['pending', 'approved'])
			)
		)
		.all();
}

/** Ends one that nobody decided; false when it was decided or used a moment ago. */
export function endFileAction(
	database: AppDatabase,
	row: Row,
	why: 'expired' | 'paused',
	now: number
): boolean {
	return database.transaction((transaction) => {
		const { changes } = transaction
			.update(heldFileActions)
			.set({ status: 'expired', description: null })
			.where(and(eq(heldFileActions.id, row.id), eq(heldFileActions.status, row.status)))
			.run();
		if (changes === 0) {
			return false;
		}
		if (row.status === 'pending') {
			settleRisk(transaction, row.id, why === 'paused' ? 'cancelled' : 'expired');
			auditDecision(
				transaction,
				{ kind: 'system' },
				'risky-action-expired',
				row,
				why === 'paused' ? { why: 'the account was paused' } : {},
				now
			);
		}
		return true;
	});
}

type Row = typeof heldFileActions.$inferSelect;

function auditDecision(
	database: Queryable,
	actor: { kind: 'system' } | { kind: 'user'; userId: string },
	kind: 'risky-action-approved' | 'risky-action-denied' | 'risky-action-expired',
	row: Row,
	detail: Record<string, string>,
	now: number
): void {
	recordAudit(
		database,
		{
			actor,
			kind,
			target: ruleText(database, row.rule).name,
			machineId: row.machineId,
			detail: { by: 'file', request: row.id, ...detail }
		},
		now
	);
}

/** Held file actions this admin may decide and can see the machine of, newest first. */
export function pendingFileActionsFor(database: Queryable, user: ConsoleUser): HeldFileSummary[] {
	if (user.role !== 'admin') {
		return [];
	}
	const rows = database
		.select({ held: heldFileActions, person: users.name, machine: machines.name })
		.from(heldFileActions)
		.innerJoin(users, eq(users.id, heldFileActions.userId))
		.innerJoin(machines, eq(machines.id, heldFileActions.machineId))
		.where(eq(heldFileActions.status, 'pending'))
		.orderBy(desc(heldFileActions.createdAt))
		.all()
		.filter(({ held }) => mayDecideHeld(database, user, held.userId));
	const visible = rows.length === 0 ? new Set<string>() : visibleMachineIds(database, user);
	return rows
		.filter(({ held }) => visible.has(held.machineId))
		.map(({ held, person, machine }) => ({
			kind: 'file-action',
			requestId: held.id,
			requestedBy: person,
			machineNames: [machine],
			description: held.description ?? '',
			heldRule: ruleText(database, held.rule).name,
			requestedIso: held.createdAt.toISOString(),
			expiresIso: held.expiresAt.toISOString()
		}));
}

export function findFileAction(database: Queryable, id: string): Row | undefined {
	return database.select().from(heldFileActions).where(eq(heldFileActions.id, id)).get();
}

/** Approves or denies one that still waits; false when it was decided a moment ago. */
export function settleFileAction(
	database: AppDatabase,
	admin: { id: string; ip: string },
	row: Row,
	decision: { kind: 'approved' } | { kind: 'denied'; note: string },
	now: number
): boolean {
	const approved = decision.kind === 'approved';
	const note = approved ? '' : decision.note.trim();
	return database.transaction((transaction) => {
		const { changes } = transaction
			.update(heldFileActions)
			.set({
				status: decision.kind,
				description: null,
				decidedBy: admin.id,
				decidedAt: new Date(now),
				denyNote: approved ? null : note,
				expiresAt: approved ? new Date(now + USE_WITHIN_MS) : row.expiresAt
			})
			.where(and(eq(heldFileActions.id, row.id), eq(heldFileActions.status, 'pending')))
			.run();
		if (changes === 0) {
			return false;
		}
		settleRisk(transaction, row.id, decision.kind);
		auditDecision(
			transaction,
			{ kind: 'user', userId: admin.id },
			approved ? 'risky-action-approved' : 'risky-action-denied',
			row,
			{ ip: admin.ip, ...(note === '' ? {} : { note }) },
			now
		);
		return true;
	});
}

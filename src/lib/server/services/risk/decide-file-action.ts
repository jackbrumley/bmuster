import type { SignInCheck } from '#lib/domain/auth/sign-in-check.ts';
import type { ApprovalDecide, HeldFileSummary } from '#lib/domain/commands/assistant-runs.ts';
import { COMMAND_LIMITS } from '#lib/domain/commands/commands.ts';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import type { RecheckRequest } from '#lib/schemas/auth/recheck.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { visibleMachineIds } from '../access/access.ts';
import { signInCheck } from '../auth/recent-sign-in.ts';
import { recheckRefusal } from '../auth/recheck.ts';
import { repeat } from '../logs/repeat.ts';
import {
	endFileAction,
	findFileAction,
	lateFileActions,
	openFileActionsOf,
	pendingFileActionsFor,
	settleFileAction
} from './held-files.ts';
import { newCodeRefusal, proofForHeld } from './second-admin.ts';

/** An admin decides on a held file action (SPEC-RISKY-ACTIONS RA3, RA5): **security work**. */
export type FileDecider = {
	database: AppDatabase;
	secretsKey: Buffer;
	user: ConsoleUser;
	sessionToken: string;
	ip: string;
	now: number;
};

export type FileDecision =
	| { kind: 'decided'; requestId: string }
	| { kind: 'refused'; status: 403 | 404 | 409 | 429; message: string };

const GONE: FileDecision = {
	kind: 'refused',
	status: 404,
	message: 'This request is not waiting any more, or is not yours to decide.'
};

/** Ends what ran out of time: every minute, and when a request is read. */
export function expireFileActions(database: AppDatabase, now: number): void {
	for (const row of lateFileActions(database, now)) {
		endFileAction(database, row, 'expired', now);
	}
}

/** A paused account's requests end, and what was approved for it can no longer be used. */
export function cancelFileActionsOf(database: AppDatabase, userId: string, now: number): void {
	for (const row of openFileActionsOf(database, userId)) {
		endFileAction(database, row, 'paused', now);
	}
}

const SWEEP_EVERY_MS = 60_000;

export function scheduleFileActionSweeps(database: AppDatabase): void {
	repeat('Expiring held file actions', SWEEP_EVERY_MS, () => {
		expireFileActions(database, Date.now());
	});
}

function pending(decider: FileDecider, id: string) {
	expireFileActions(decider.database, decider.now);
	const request = pendingFileActionsFor(decider.database, decider.user).find(
		(candidate) => candidate.requestId === id
	);
	const row = findFileAction(decider.database, id);
	if (request === undefined || row === undefined) {
		return undefined;
	}
	const held = { requesterId: row.userId, askedAt: row.createdAt.getTime() };
	return { request, row, proof: proofForHeld(decider.database, decider.user, held) };
}

/** What the page shows; undefined when it no longer waits for this admin. */
export function fileActionView(
	decider: FileDecider,
	id: string
): { request: HeldFileSummary; decide: ApprovalDecide } | undefined {
	const found = pending(decider, id);
	if (found === undefined) {
		return undefined;
	}
	const { database, sessionToken, user, now } = decider;
	const { proof, request } = found;
	if (proof.kind === 'refused') {
		return { request, decide: { kind: 'no', why: proof.message } };
	}
	const signIn: SignInCheck =
		proof.kind === 'new-code'
			? { kind: 'code' }
			: signInCheck(database, sessionToken, user.id, COMMAND_LIMITS.recentSignInMs, now);
	return { request, decide: { kind: 'yes', signIn } };
}

/** How one that no longer waits ended, for an admin whose page is still open on it. */
export function settledFileAction(
	decider: FileDecider,
	id: string
): 'approved' | 'denied' | 'expired' | undefined {
	const row = findFileAction(decider.database, id);
	if (row === undefined || !visibleMachineIds(decider.database, decider.user).has(row.machineId)) {
		return undefined;
	}
	switch (row.status) {
		case 'pending':
			return undefined;
		case 'used':
			return 'approved';
		case 'approved':
		case 'denied':
		case 'expired':
			return row.status;
	}
}

export async function approveFileAction(
	decider: FileDecider,
	id: string,
	recheck: RecheckRequest
): Promise<FileDecision> {
	const found = pending(decider, id);
	if (found === undefined) {
		return GONE;
	}
	if (found.proof.kind === 'refused') {
		return { kind: 'refused', status: 403, message: found.proof.message };
	}
	const refusal =
		found.proof.kind === 'new-code'
			? await newCodeRefusal(decider, recheck)
			: await recheckRefusal(decider, 'command', recheck);
	if (refusal !== undefined) {
		return { kind: 'refused', status: refusal.status, message: refusal.message };
	}
	return settle(decider, found.row, { kind: 'approved' });
}

export function denyFileAction(decider: FileDecider, id: string, note: string): FileDecision {
	const found = pending(decider, id);
	return found === undefined ? GONE : settle(decider, found.row, { kind: 'denied', note });
}

function settle(
	decider: FileDecider,
	row: NonNullable<ReturnType<typeof findFileAction>>,
	decision: Parameters<typeof settleFileAction>[3]
): FileDecision {
	const { database, user, ip, now } = decider;
	if (!settleFileAction(database, { id: user.id, ip }, row, decision, now)) {
		return GONE;
	}
	return { kind: 'decided', requestId: row.id };
}

import type { AppDatabase } from '../../database/connection.ts';
import { cancelFileActionsOf } from '../risk/decide-file-action.ts';
import type { Relay } from '../sessions/relay.ts';
import { reviewAllSessions } from '../sessions/session-access.ts';
import { sweepShareLinks } from '../share-links/share-links.ts';
import { cancelPendingRun, cancelStartedRun } from './assistant-pending.ts';
import type { CommandRunner } from './command-runner.ts';
import { openRunsOf } from './command-runs.ts';

/**
 * Ends what a person who was just paused has going (SPEC-RISKY-ACTIONS part 2): sessions, share
 * links in use, commands not started on a machine yet, and what waits for approval. A command a
 * machine already runs cannot be called back.
 */
export function stopEverythingOf(
	context: { database: AppDatabase; relay: Relay; runner: CommandRunner },
	userId: string,
	now: number
): void {
	const { database, relay, runner } = context;
	reviewAllSessions(database, relay, now);
	for (const run of openRunsOf(database, userId)) {
		if (run.status === 'pending-approval') {
			cancelPendingRun({ database, runner, now }, run, 'pause', userId);
		} else if (run.status === 'running') {
			cancelStartedRun({ database, runner, now }, run, 'pause', userId);
		}
	}
	cancelFileActionsOf(database, userId, now);
	sweepShareLinks(database, relay, now);
}

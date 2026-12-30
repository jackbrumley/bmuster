import { createLineWatch } from '#lib/domain/risk/line-watch.ts';
import type { OsFamily } from '#lib/domain/machines/machine.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { serverLog } from '../logs/server-log.ts';
import type { SessionWatcher } from '../sessions/relay-session.ts';
import type { SessionRecord } from '../sessions/session-record.ts';
import {
	checkTerminalLine,
	pauseIfTooRisky,
	recordRisk,
	riskMode,
	type RiskCheck
} from './risk.ts';

type Found = Exclude<RiskCheck, { kind: 'clear' }>;

/**
 * Looks at each line sent in a terminal (SPEC-RISKY-ACTIONS RA6): **security work**. It records
 * which rule matched and never the line, which is gone when this returns. It holds nothing, and a
 * mistake in it must never disturb the terminal.
 */
export function watchTerminal(
	database: AppDatabase,
	record: SessionRecord,
	machine: { name: string; osFamily: OsFamily }
): SessionWatcher {
	const { userId, machineId, ip } = record;
	const watch = createLineWatch();
	const failed = (caught: unknown): void => {
		// The error's name only: its message could quote the line.
		const name = caught instanceof Error ? caught.name : 'unknown error';
		serverLog('error', 'sessions', `Could not check a terminal line: ${name}`, machineId);
	};

	/** What stands out most in these lines: a rule that holds elsewhere, or else the first one. */
	function mostRisky(lines: readonly string[], now: number): Found | undefined {
		let first: Found | undefined;
		for (const line of lines) {
			const found = checkTerminalLine(database, userId, line, machine.osFamily, now);
			if (found.kind === 'held' || (found.kind === 'watched' && found.level === 'hold')) {
				return found;
			}
			if (found.kind === 'watched') first ??= found;
		}
		return first;
	}

	function write(found: Found, now: number): void {
		database.transaction((transaction) => {
			recordRisk(
				transaction,
				found,
				{
					id: crypto.randomUUID(),
					userId,
					way: 'terminal',
					machines: [{ id: machineId, name: machine.name }],
					ip
				},
				now
			);
		});
	}

	return {
		shown: (data) => {
			try {
				if (riskMode(database) !== 'off') watch.shown(data);
			} catch (caught) {
				failed(caught);
			}
		},
		typed: (data) => {
			try {
				if (riskMode(database) === 'off') return;
				const now = Date.now();
				// The same line as typed and as shown is one action, and so is a pasted block.
				const found = mostRisky(watch.typed(data), now);
				if (found !== undefined) {
					write(found, now);
					pauseIfTooRisky(database, userId, ip, now);
				}
			} catch (caught) {
				failed(caught);
			}
		}
	};
}

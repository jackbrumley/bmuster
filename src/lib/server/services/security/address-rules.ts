import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import type { AuditKind } from '#lib/domain/activity/activity.ts';
import { isRefusalKind } from '#lib/domain/security/address-blocking.ts';
import { covers, limitKey, parseRange } from '#lib/domain/settings/client-address.ts';
import type { AddressActivity, AddressRuleRequest } from '#lib/schemas/security/address-rules.ts';
import type { AppDatabase, Queryable } from '../../database/connection.ts';
import { addressBlocks, addressRules, blockedAttempts } from '../../database/schema.ts';
import { recordAudit } from '../audit/audit.ts';
import { alertAdmins, type AlertSource } from '../notifications/security-alerts.ts';
import { updateSettingAsSystem } from '../settings/settings.ts';
import { trustedProxies } from '../settings/trusted-proxies.ts';
import { addressGuard, isLoopback, OTHER_ADDRESSES } from './address-guard.ts';

/**
 * What an admin sees and changes about addresses (SPEC-SECURITY-TAB 2 to 4): **security work**.
 * Every change is audited and alerts all admins, and counts from the next request.
 */
const SHOWN_MS = 7 * 24 * 60 * 60_000;
const SHOWN_ADDRESSES = 100;
/** Rows read for the page: the latest ones, so a long attack cannot make the page slow. */
const READ_ROWS = 5_000;

export function addressActivity(database: Queryable, now: number): AddressActivity {
	const rows = database
		.select()
		.from(blockedAttempts)
		.where(gt(blockedAttempts.lastAt, new Date(now - SHOWN_MS)))
		.orderBy(desc(blockedAttempts.lastAt))
		.limit(READ_ROWS)
		.all();
	const attempts = new Map<string, AddressActivity['attempts'][number]>();
	for (const row of rows) {
		if (!isRefusalKind(row.kind)) {
			continue;
		}
		const { kind, count, path, address } = row;
		const seen = attempts.get(address);
		if (seen === undefined) {
			attempts.set(address, {
				address,
				together: address === OTHER_ADDRESSES,
				total: count,
				lastIso: row.lastAt.toISOString(),
				kinds: [{ kind, count, path }]
			});
			continue;
		}
		seen.total += count;
		const same = seen.kinds.find((known) => known.kind === kind);
		if (same === undefined) {
			seen.kinds.push({ kind, count, path });
		} else {
			same.count += count;
		}
	}
	const blocks = new Map<string, AddressActivity['blocks'][number]>();
	for (const row of runningBlocks(database, now)) {
		if (isRefusalKind(row.reason) && !blocks.has(row.address)) {
			blocks.set(row.address, {
				address: row.address,
				reason: row.reason,
				watched: row.watched,
				untilIso: row.until.toISOString()
			});
		}
	}
	return {
		attempts: [...attempts.values()].slice(0, SHOWN_ADDRESSES),
		blocks: [...blocks.values()],
		rules: database
			.select({ range: addressRules.range, action: addressRules.action })
			.from(addressRules)
			.orderBy(addressRules.action, addressRules.createdAt)
			.all()
	};
}

function runningBlocks(database: Queryable, now: number) {
	return database
		.select()
		.from(addressBlocks)
		.where(and(gt(addressBlocks.until, new Date(now)), isNull(addressBlocks.liftedAt)))
		.orderBy(desc(addressBlocks.until))
		.all();
}

export type AddressChange =
	{ kind: 'changed' } | { kind: 'refused'; status: 400 | 404 | 409; message: string };

const refused = (status: 400 | 404 | 409, message: string): AddressChange => ({
	kind: 'refused',
	status,
	message
});

/** Whether either range holds the other: a rule on part of a proxy's range hits it too. */
function overlap(one: string, other: string): boolean {
	const a = parseRange(one);
	const b = parseRange(other);
	return (
		a.kind === 'range' &&
		b.kind === 'range' &&
		(covers(a.range, b.range) || covers(b.range, a.range))
	);
}

/** Why this range may not always be blocked; undefined when it may. */
function blockProblem(database: Queryable, range: string, ownAddress: string): string | undefined {
	if (overlap(range, ownAddress) || overlap(range, limitKey(ownAddress))) {
		return 'You are using this address now, so blocking it would lock you out.';
	}
	if (isLoopback(range.split('/', 1)[0] ?? '')) {
		return 'That is this computer itself. It is never blocked.';
	}
	return trustedProxies(database).some((proxy) => overlap(range, proxy))
		? 'A trusted proxy uses this address, so blocking it would block everybody behind it.'
		: undefined;
}

function record(
	database: Queryable,
	source: AlertSource,
	kind: AuditKind,
	target: string,
	now: number
): void {
	const actor =
		source.kind === 'user'
			? ({ kind: 'user', userId: source.userId } as const)
			: ({ kind: 'system' } as const);
	recordAudit(
		database,
		{
			actor,
			kind,
			target,
			machineId: null,
			detail: actor.kind === 'user' ? {} : { source: 'the server command line' }
		},
		now
	);
}

type Source = Extract<AlertSource, { kind: 'user' | 'command-line' }>;

function alert(database: Queryable, what: string, source: Source, now: number): void {
	alertAdmins(database, { kind: 'settings-changed', settings: [what] }, source, now);
}

/** Always allows or always blocks a range; a rule there already changes to this one. */
export function saveAddressRule(
	database: AppDatabase,
	source: Source,
	rule: AddressRuleRequest,
	now: number
): AddressChange {
	const { range, action } = rule;
	if (action === 'block' && source.kind === 'user') {
		const problem = blockProblem(database, range, source.ip);
		if (problem !== undefined) {
			return refused(409, problem);
		}
	}
	database.transaction((transaction) => {
		const row = {
			action,
			createdAt: new Date(now),
			createdBy: source.kind === 'user' ? source.userId : null
		};
		transaction
			.insert(addressRules)
			.values({ range, ...row })
			.onConflictDoUpdate({ target: addressRules.range, set: row })
			.run();
		if (action === 'allow') {
			lift(transaction, range, now);
		}
		record(
			transaction,
			source,
			action === 'allow' ? 'address-always-allowed' : 'address-always-blocked',
			range,
			now
		);
		alert(
			transaction,
			action === 'allow' ? `Always allow ${range}` : `Always block ${range}`,
			source,
			now
		);
	});
	addressGuard(database).tick(now);
	return { kind: 'changed' };
}

export function removeAddressRule(
	database: AppDatabase,
	source: Source,
	range: string,
	now: number
): AddressChange {
	const removed = database.transaction((transaction) => {
		const { changes } = transaction.delete(addressRules).where(eq(addressRules.range, range)).run();
		if (changes === 0) {
			return false;
		}
		record(transaction, source, 'address-rule-removed', range, now);
		alert(transaction, `The rule for ${range} was removed`, source, now);
		return true;
	});
	if (!removed) {
		return refused(404, `${range} is not in the list any more.`);
	}
	addressGuard(database).tick(now);
	return { kind: 'changed' };
}

/** Ends the running blocks of every address in the range; how many there were. */
function lift(database: Queryable, range: string, now: number): number {
	const running = runningBlocks(database, now).filter((block) => overlap(range, block.address));
	for (const block of running) {
		database
			.update(addressBlocks)
			.set({ liftedAt: new Date(now) })
			.where(eq(addressBlocks.id, block.id))
			.run();
	}
	return running.length;
}

export function unblockAddress(
	database: AppDatabase,
	source: Source,
	range: string,
	now: number
): AddressChange {
	// What is only in memory yet is written first, or this would miss a block made just now.
	addressGuard(database).tick(now);
	const lifted = database.transaction((transaction) => {
		if (lift(transaction, range, now) === 0) {
			return false;
		}
		record(transaction, source, 'address-unblocked', range, now);
		return true;
	});
	if (!lifted) {
		return refused(404, `${range} is not blocked now.`);
	}
	addressGuard(database).tick(now);
	return { kind: 'changed' };
}

/** `bmuster-server blocking off`: the way back in for someone every rule keeps out. */
export function turnBlockingOffFromHost(database: AppDatabase, now: number): void {
	database.transaction((transaction) => {
		updateSettingAsSystem(transaction, 'addressBlocking', 'off', 'the server command line', now);
		alert(transaction, 'Block addresses that attack', { kind: 'command-line' }, now);
	});
}

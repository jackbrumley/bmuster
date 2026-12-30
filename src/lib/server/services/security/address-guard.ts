import { and, count as sqlCount, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import {
	BLOCK_AT_POINTS,
	blockMs,
	pointsFor,
	POINTS_WINDOW_MS,
	STEPS_WINDOW_MS,
	type AddressBlockingMode,
	type RefusalKind
} from '#lib/domain/security/address-blocking.ts';
import {
	covers,
	isPrivateAddress,
	limitKey,
	parseRange,
	traceClient,
	type AddressRange
} from '#lib/domain/settings/client-address.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { addressBlocks, addressRules, blockedAttempts } from '../../database/schema.ts';
import { isAgentPath } from '../../guards/agent-paths.ts';
import { isBearerPath } from '../../guards/bearer-paths.ts';
import {
	registerAddressWatch,
	type AddressWatch,
	type RawVisit,
	type Refusal
} from '../limits/refusals.ts';
import { announceChange } from '../live/changes.ts';
import { repeat } from '../logs/repeat.ts';
import { serverLog } from '../logs/server-log.ts';
import { getSetting } from '../settings/settings.ts';
import { trustedRanges } from '../settings/trusted-proxies.ts';
import { alertAttack } from './attack-alerts.ts';

/**
 * Counts what the server refuses and blocks addresses that attack (SPEC-SECURITY-TAB 2 and 3):
 * **security work**. Everything a request touches is in memory; `tick` writes it every few seconds
 * and takes in what an admin or the server's command line changed. A block saves work and noise. It
 * is not the lock on the door: sign-in, access and signatures are checked whatever this says, so
 * trouble in here is logged and never refuses, or lets in, anybody.
 */
const HOUR = 60 * 60_000;
/** Beyond this many addresses the oldest is forgotten, so memory stays bounded. */
const MAX_ADDRESSES = 20_000;
/** Lines written at once, and new lines an hour; the rest are counted as other addresses. */
const MAX_LINES = 500;
const MAX_LINES_AN_HOUR = 2_000;
const KEEP_LINES = 100_000;
const KEEP_MS = 30 * 24 * HOUR;
const PATH_LENGTH = 120;
const BURST = { refusals: 500, windowMs: 10 * 60_000 } as const;

/** How often open pages load again because of new attempts; a new block is told at once. */
const TELL_EVERY_MS = 60_000;

export const OTHER_ADDRESSES = 'other addresses';

/** `always`: an admin chose it, so it refuses people who are signed in too. */
type Verdict = 'none' | 'blocked' | 'always';

type Block = { until: number };
type NewBlock = { address: string; reason: RefusalKind; step: number; at: number; until: number };
type Line = {
	address: string;
	kind: RefusalKind;
	hour: number;
	count: number;
	lastAt: number;
	path: string;
};

export type AddressGuard = AddressWatch & {
	verdict: (address: string, now: number) => Verdict;
	/** Writes what was counted and reads what changed; also called right after a change. */
	tick: (now: number) => void;
};

/** Pages whose address holds a secret: only the part before it is kept. */
const SECRET_PATH = /^(\/(?:s|invite|login\/reset|auth\/oidc)\/).+/i;

/** What may be written down of a path a stranger sent. */
export function shownPath(path: string): string {
	const [plain = ''] = path.split(/[?#]/, 1);
	const kept = plain.replace(SECRET_PATH, '$1…').replace(/[^\x20-\x7e…]/g, '?');
	return kept.length > PATH_LENGTH ? `${kept.slice(0, PATH_LENGTH - 1)}…` : kept;
}

function remember<V>(map: Map<string, V>, key: string, value: V): void {
	map.delete(key);
	if (map.size >= MAX_ADDRESSES) {
		const [oldest] = map.keys();
		if (oldest !== undefined) map.delete(oldest);
	}
	map.set(key, value);
}

function rangeOf(text: string): AddressRange {
	const parsed = parseRange(text);
	if (parsed.kind === 'refused') {
		throw new Error(`The stored address rule '${text}' is not a valid range`);
	}
	return parsed.range;
}

function holds(ranges: readonly AddressRange[], address: string): boolean {
	const parsed = parseRange(address);
	return parsed.kind === 'range' && ranges.some((range) => covers(range, parsed.range));
}

const LOOPBACK = [rangeOf('127.0.0.0/16'), rangeOf('::1')];
/** This computer. */
export const isLoopback = (address: string): boolean =>
	address.startsWith('127.') || holds(LOOPBACK, address);

const guards = new WeakMap<AppDatabase, AddressGuard>();

/** The one guard of a database: the hooks, the pages and the timer all see the same blocks. */
export function addressGuard(database: AppDatabase): AddressGuard {
	const known = guards.get(database);
	if (known !== undefined) {
		return known;
	}
	const guard = makeGuard(database);
	guards.set(database, guard);
	return guard;
}

const TICK_MS = 5_000;

/** Start-up: a rule that cannot be read stops it here. */
export function startAddressGuard(database: AppDatabase): void {
	const guard = addressGuard(database);
	registerAddressWatch(guard);
	repeat('Watching addresses', TICK_MS, () => {
		guard.tick(Date.now());
	});
}

function makeGuard(database: AppDatabase): AddressGuard {
	let mode: AddressBlockingMode = 'off';
	let allowed: AddressRange[] = [];
	let refusedAlways: AddressRange[] = [];
	const blocks = new Map<string, Block>();
	const points = new Map<string, { startedAt: number; points: number }>();
	let lines = new Map<string, Line>();
	let newBlocks: NewBlock[] = [];
	let written = { hour: 0, keys: new Set<string>() };
	let burst = { startedAt: 0, refusals: 0, alerted: false };
	let prunedAt = 0;
	let untold = false;
	let toldAt = 0;
	/** Proxies nobody trusts yet, whose one address is everybody's: signed-in people came through. */
	const sharedByPeople = new Map<string, true>();

	/** This computer, trusted proxies and the Always allow list. */
	const exempt = (address: string): boolean =>
		isLoopback(address) || holds(trustedRanges(database), address) || holds(allowed, address);

	function reload(now: number): void {
		// All read before anything is replaced: if one fails, the last known list stays in force.
		const nextMode = getSetting(database, 'addressBlocking');
		const rules = database.select().from(addressRules).all();
		const nextAllowed = rules
			.filter((rule) => rule.action === 'allow')
			.map((r) => rangeOf(r.range));
		const nextRefused = rules
			.filter((rule) => rule.action === 'block')
			.map((r) => rangeOf(r.range));
		const active = database
			.select({ address: addressBlocks.address, until: addressBlocks.until })
			.from(addressBlocks)
			.where(
				and(
					gt(addressBlocks.until, new Date(now)),
					isNull(addressBlocks.liftedAt),
					eq(addressBlocks.watched, nextMode !== 'on')
				)
			)
			.limit(MAX_ADDRESSES)
			.all();
		mode = nextMode;
		allowed = nextAllowed;
		refusedAlways = nextRefused;
		blocks.clear();
		for (const row of active) {
			const until = Math.max(row.until.getTime(), blocks.get(row.address)?.until ?? 0);
			blocks.set(row.address, { until });
		}
	}

	function verdict(address: string, now: number): Verdict {
		if (mode === 'off' || exempt(address)) {
			return 'none';
		}
		if (holds(refusedAlways, address)) {
			return 'always';
		}
		if (sharedByPeople.has(limitKey(address))) {
			return 'none';
		}
		const block = mode === 'on' ? blocks.get(limitKey(address)) : undefined;
		return block !== undefined && block.until > now ? 'blocked' : 'none';
	}

	function earn(address: string, kind: RefusalKind, now: number): void {
		const worth = pointsFor(kind);
		if (mode === 'off' || worth === 0 || exempt(address)) {
			return;
		}
		const key = limitKey(address);
		if (sharedByPeople.has(key)) {
			return;
		}
		const block = blocks.get(key);
		if (block !== undefined && block.until > now) {
			return;
		}
		const before = points.get(key);
		const fresh = before === undefined || now - before.startedAt >= POINTS_WINDOW_MS;
		const total = (fresh ? 0 : before.points) + worth;
		if (total < BLOCK_AT_POINTS) {
			if (fresh) {
				remember(points, key, { startedAt: now, points: total });
			} else {
				before.points = total;
			}
			return;
		}
		points.delete(key);
		const step =
			database
				.select({ total: sqlCount() })
				.from(addressBlocks)
				.where(
					and(
						eq(addressBlocks.address, key),
						eq(addressBlocks.watched, mode !== 'on'),
						gt(addressBlocks.startedAt, new Date(now - STEPS_WINDOW_MS))
					)
				)
				.get()?.total ?? 0;
		const until = now + blockMs(step);
		remember(blocks, key, { until });
		newBlocks.push({ address: key, reason: kind, step, at: now, until });
	}

	function count(refusal: Refusal, now: number): void {
		const hour = Math.floor(now / HOUR) * HOUR;
		const address = lines.size < MAX_ADDRESSES ? limitKey(refusal.address) : OTHER_ADDRESSES;
		const key = `${address} ${refusal.kind} ${String(hour)}`;
		const line = lines.get(key);
		const path = address === OTHER_ADDRESSES ? '' : shownPath(refusal.path);
		if (line === undefined) {
			lines.set(key, { address, kind: refusal.kind, hour, count: 1, lastAt: now, path });
		} else {
			line.count += 1;
			line.lastAt = now;
			line.path = path;
		}
		if (now - burst.startedAt >= BURST.windowMs) {
			burst = { startedAt: now, refusals: 0, alerted: false };
		}
		burst.refusals += 1;
	}

	/** Trouble here is logged: the request was refused already, and stays refused. */
	function contained(what: string, work: () => void): void {
		try {
			work();
		} catch (caught) {
			serverLog('error', 'http', `${what} failed: ${String(caught)}`);
		}
	}

	function refused(refusal: Refusal): void {
		contained('Counting a refused request', () => {
			const now = Date.now();
			count(refusal, now);
			if (!refusal.harmless) {
				earn(refusal.address, refusal.kind, now);
			}
		});
	}

	/** At most `MAX_LINES`, the busiest first; what does not fit is counted together. */
	function linesToWrite(now: number): Line[] {
		const hour = Math.floor(now / HOUR) * HOUR;
		if (written.hour !== hour) {
			written = { hour, keys: new Set() };
		}
		const others = new Map<string, Line>();
		const kept: Line[] = [];
		// Room for one line of other addresses for each kind, in this hour and the one before.
		const room = MAX_LINES - 20;
		for (const [key, line] of [...lines].toSorted((a, b) => b[1].count - a[1].count)) {
			const known = written.keys.has(key);
			if (
				line.address !== OTHER_ADDRESSES &&
				kept.length < room &&
				(known || written.keys.size < MAX_LINES_AN_HOUR)
			) {
				written.keys.add(key);
				kept.push(line);
				continue;
			}
			const otherKey = `${line.kind} ${String(line.hour)}`;
			const other = others.get(otherKey);
			if (other === undefined) {
				others.set(otherKey, { ...line, address: OTHER_ADDRESSES, path: '' });
			} else {
				other.count += line.count;
				other.lastAt = Math.max(other.lastAt, line.lastAt);
			}
		}
		return [...kept, ...others.values()];
	}

	function write(now: number): void {
		const toWrite = linesToWrite(now);
		const blocked = newBlocks;
		const inBurst = burst.refusals >= BURST.refusals && !burst.alerted;
		// Forgotten even if writing fails: a full disk must not become a full memory.
		lines = new Map();
		newBlocks = [];
		if (toWrite.length === 0 && blocked.length === 0) {
			return;
		}
		database.transaction((transaction) => {
			for (const line of toWrite) {
				transaction
					.insert(blockedAttempts)
					.values({ ...line, hour: new Date(line.hour), lastAt: new Date(line.lastAt) })
					.onConflictDoUpdate({
						target: [blockedAttempts.address, blockedAttempts.kind, blockedAttempts.hour],
						set: {
							count: sql`${blockedAttempts.count} + ${line.count}`,
							lastAt: new Date(line.lastAt),
							path: line.path
						}
					})
					.run();
			}
			const watched = mode !== 'on';
			for (const block of blocked.slice(0, MAX_LINES)) {
				transaction
					.insert(addressBlocks)
					.values({
						id: crypto.randomUUID(),
						address: block.address,
						reason: block.reason,
						step: block.step,
						watched,
						startedAt: new Date(block.at),
						until: new Date(block.until),
						liftedAt: null
					})
					.run();
			}
			for (const block of blocked) {
				alertAttack(
					transaction,
					{
						kind: 'address-blocked',
						address: block.address,
						reason: block.reason,
						minutes: Math.round((block.until - block.at) / 60_000),
						watched
					},
					{ kind: 'server' },
					now
				);
			}
			if (inBurst) {
				alertAttack(
					transaction,
					{ kind: 'attack-burst', refusals: burst.refusals },
					{ kind: 'server' },
					now
				);
			}
		});
		if (inBurst) {
			burst.alerted = true;
		}
		untold ||= toWrite.length > 0;
	}

	function tell(now: number): void {
		if (untold && now - toldAt >= TELL_EVERY_MS) {
			untold = false;
			toldAt = now;
			announceChange();
		}
	}

	function prune(now: number): void {
		if (now - prunedAt < HOUR) {
			return;
		}
		prunedAt = now;
		const cutoff = new Date(now - KEEP_MS);
		database.delete(blockedAttempts).where(lt(blockedAttempts.lastAt, cutoff)).run();
		database.delete(addressBlocks).where(lt(addressBlocks.until, cutoff)).run();
		for (const table of [blockedAttempts, addressBlocks]) {
			database
				.delete(table)
				.where(
					sql`rowid NOT IN (SELECT rowid FROM ${table} ORDER BY rowid DESC LIMIT ${KEEP_LINES})`
				)
				.run();
		}
	}

	/** The visitor behind a raw request, and whether its refusals may be held against it. */
	function visitorOf(visit: RawVisit): { address: string; harmless: boolean } {
		const trace = traceClient(visit.connection, visit.forwardedFor, trustedRanges(database));
		return {
			address: trace.address,
			harmless: isHarmless({
				crossSite: visit.crossSite,
				throughUntrustedProxy: trace.claim.kind === 'claimed' && trace.claim.by === 'connection',
				address: trace.address,
				path: visit.path
			})
		};
	}

	// A bad rule stops the start-up: better than quietly refusing nobody.
	reload(Date.now());

	return {
		verdict,
		refused,
		signedInThrough(address) {
			remember(sharedByPeople, limitKey(address), true);
		},
		rawRefused(visit, kind) {
			contained('Looking at a refused request', () => {
				refused({ ...visitorOf(visit), kind, path: visit.path });
			});
		},
		turnsAway(visit) {
			if (mode === 'off' || isAgentPath(visit.path)) {
				return false;
			}
			const visitor = visitorOf(visit);
			const found = verdict(visitor.address, Date.now());
			// A cookie proves nothing yet: the hook after the session check refuses a made-up one.
			if (found === 'none' || (found === 'blocked' && visit.hasSessionCookie)) {
				return false;
			}
			refused({ ...visitor, kind: 'blocked', path: visit.path });
			return true;
		},
		tick(now) {
			contained('Writing down refused requests', () => {
				write(now);
				tell(now);
				prune(now);
			});
			contained('Reading the address rules', () => {
				reload(now);
			});
		}
	};
}

/**
 * What is counted but never held against an address:
 * - a request another website made a browser send, or any page could get its visitors blocked. An
 *   attacker can send the same header, and gains only that the slower limits deal with them;
 * - one a private address passes on with a forwarding header: a proxy nobody has trusted yet, whose
 *   one address is everybody's;
 * - AI assistants' routes, which many customers of one provider reach from the same addresses.
 */
export function isHarmless(visit: {
	crossSite: boolean;
	throughUntrustedProxy: boolean;
	address: string;
	path: string;
}): boolean {
	return (
		visit.crossSite ||
		(visit.throughUntrustedProxy && isPrivateAddress(visit.address)) ||
		isBearerPath(visit.path) ||
		isAgentPath(visit.path)
	);
}

import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { parseRange, type AddressRange } from '#lib/domain/settings/client-address.ts';
import { TRUSTED_PROXIES_LABEL, type ProxyChange } from '#lib/domain/settings/trusted-proxies.ts';
import { addedProxySchema } from '#lib/schemas/settings/trusted-proxies.ts';
import type { AppDatabase, Queryable } from '../../database/connection.ts';
import { settings } from '../../database/schema.ts';
import { recordAudit } from '../audit/audit.ts';

/**
 * The proxies this server believes about who is asking (SPEC-PROXY rules 1 and 7): **security
 * work**. One row in the settings table. Every request reads the list, so it is kept in memory and
 * replaced once a save is committed; only `saveTrustedProxies` writes the row.
 */
const KEY = 'proxies.trusted';

const storedSchema = z.array(z.string());

const inMemory = new WeakMap<AppDatabase, readonly AddressRange[]>();

export function trustedProxies(database: Queryable): string[] {
	const row = database.select().from(settings).where(eq(settings.key, KEY)).get();
	return row === undefined ? [] : storedSchema.parse(JSON.parse(row.value));
}

function rangesOf(proxies: readonly string[]): AddressRange[] {
	return proxies.map((proxy) => {
		const parsed = parseRange(proxy);
		if (parsed.kind === 'refused') {
			throw new Error(`The stored trusted proxy '${proxy}' is not a valid range`);
		}
		return parsed.range;
	});
}

export function trustedRanges(database: AppDatabase): readonly AddressRange[] {
	const known = inMemory.get(database);
	if (known !== undefined) {
		return known;
	}
	const ranges = rangesOf(trustedProxies(database));
	inMemory.set(database, ranges);
	return ranges;
}

export type TrustedProxiesChange =
	{ kind: 'changed'; proxies: string[] } | { kind: 'refused'; status: 400 | 404; message: string };

type NextList =
	{ kind: 'next'; proxies: string[] } | Extract<TrustedProxiesChange, { kind: 'refused' }>;

function nextList(current: readonly string[], change: ProxyChange): NextList {
	switch (change.kind) {
		case 'add': {
			const added = addedProxySchema(current).safeParse(change.proxy);
			return added.success
				? { kind: 'next', proxies: [...current, added.data] }
				: {
						kind: 'refused',
						status: 400,
						message: added.error.issues.map((issue) => issue.message).join(' ')
					};
		}
		case 'remove':
			return current.includes(change.proxy)
				? { kind: 'next', proxies: current.filter((proxy) => proxy !== change.proxy) }
				: {
						kind: 'refused',
						status: 404,
						message: `${change.proxy} is not in the list any more.`
					};
	}
}

const listText = (proxies: readonly string[]): string =>
	proxies.length === 0 ? 'none' : proxies.join(', ');

/**
 * Trusts one more proxy, or one fewer, for an admin, and audits the old and new lists. The next
 * request is judged by the new one. `alongside` runs in the same transaction: the alert, which a
 * foundation area cannot send itself (AGENTS.md section 6).
 */
export function saveTrustedProxies(
	database: AppDatabase,
	actorUserId: string,
	change: ProxyChange,
	alongside: (transaction: Queryable) => void,
	now: number
): TrustedProxiesChange {
	const saved = database.transaction((transaction): TrustedProxiesChange => {
		const before = trustedProxies(transaction);
		const next = nextList(before, change);
		if (next.kind === 'refused') {
			return next;
		}
		const row = {
			value: JSON.stringify(next.proxies),
			updatedAt: new Date(now),
			updatedBy: actorUserId
		};
		transaction
			.insert(settings)
			.values({ key: KEY, ...row })
			.onConflictDoUpdate({ target: settings.key, set: row })
			.run();
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: actorUserId },
				kind: 'setting-changed',
				target: TRUSTED_PROXIES_LABEL,
				machineId: null,
				detail: { from: listText(before), to: listText(next.proxies) }
			},
			now
		);
		alongside(transaction);
		return { kind: 'changed', proxies: next.proxies };
	});
	if (saved.kind === 'changed') {
		inMemory.set(database, rangesOf(saved.proxies));
	}
	return saved;
}

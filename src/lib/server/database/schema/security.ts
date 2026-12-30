import { index, integer, primaryKey, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';
import { users } from './users.ts';

/**
 * What the server refused (SPEC-SECURITY-TAB 2): one row for each address, kind and hour, so an
 * attack adds to a count and not to the table.
 */
export const blockedAttempts = sqliteTable(
	'blocked_attempts',
	{
		/** The address as the limits count it: an IPv6 one by its /64. */
		address: text().notNull(),
		kind: text().notNull(),
		/** The start of the hour. */
		hour: integer({ mode: 'timestamp_ms' }).notNull(),
		count: integer().notNull(),
		lastAt: integer({ mode: 'timestamp_ms' }).notNull(),
		/** The last path tried, cut short and without its query; empty when there is none to show. */
		path: text().notNull()
	},
	(table) => [
		primaryKey({ columns: [table.address, table.kind, table.hour] }),
		index('blocked_attempts_last').on(table.lastAt)
	]
);

/** An address that earned a block, or would have in Watch only (SPEC-SECURITY-TAB 3). */
export const addressBlocks = sqliteTable(
	'address_blocks',
	{
		id: text().primaryKey(),
		address: text().notNull(),
		/** The kind of refusal that tipped it over. */
		reason: text().notNull(),
		/** How many blocks the address had in the 30 days before this one. */
		step: integer().notNull(),
		/** Recorded in Watch only: nothing was refused because of it. */
		watched: integer({ mode: 'boolean' }).notNull(),
		startedAt: integer({ mode: 'timestamp_ms' }).notNull(),
		until: integer({ mode: 'timestamp_ms' }).notNull(),
		/** When someone lifted it early; null when nobody did. */
		liftedAt: integer({ mode: 'timestamp_ms' })
	},
	(table) => [
		index('address_blocks_address').on(table.address, table.startedAt),
		index('address_blocks_until').on(table.until)
	]
);

/** Addresses and ranges an admin always allows or always blocks. */
export const addressRules = sqliteTable('address_rules', {
	range: text().primaryKey(),
	action: text({ enum: ['allow', 'block'] }).notNull(),
	createdAt: integer({ mode: 'timestamp_ms' }).notNull(),
	/** Null when it came from the server's command line. */
	createdBy: text().references(() => users.id)
});

/**
 * Browsers a person has signed in with (SPEC-SECURITY-TAB 6). Only the SHA-256 of the cookie's
 * token is kept. It proves nothing: it only decides whether a sign-in is worth an alert.
 */
export const knownDevices = sqliteTable(
	'known_devices',
	{
		id: text().primaryKey(),
		userId: text()
			.notNull()
			.references(() => users.id),
		tokenHash: text().notNull(),
		firstSeenAt: integer({ mode: 'timestamp_ms' }).notNull(),
		lastSeenAt: integer({ mode: 'timestamp_ms' }).notNull()
	},
	(table) => [unique('known_devices_user_token').on(table.userId, table.tokenHash)]
);

/** One alert of a kind an hour (SPEC-SECURITY-TAB 5): when the last went, and how many since. */
export const securityAlertCounts = sqliteTable('security_alert_counts', {
	kind: text().primaryKey(),
	alertedAt: integer({ mode: 'timestamp_ms' }).notNull(),
	since: integer().notNull()
});

/** Where Activity is forwarded as syslog (SPEC-SECURITY-TAB 7): one row, `id` is always 1. */
export const logForwarding = sqliteTable('log_forwarding', {
	id: integer().primaryKey(),
	enabled: integer({ mode: 'boolean' }).notNull(),
	host: text().notNull(),
	port: integer().notNull(),
	transport: text({ enum: ['tls', 'tcp', 'udp'] }).notNull(),
	/** PEM of a private authority to trust for TLS; null for the public ones. */
	caPem: text(),
	/** The rowid of the last audit entry sent: the next one is where to go on. */
	position: integer().notNull(),
	lastSentAt: integer({ mode: 'timestamp_ms' }),
	/** Why the last try failed; null after one that worked. */
	lastError: text()
});

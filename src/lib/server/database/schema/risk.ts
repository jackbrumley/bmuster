import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { users } from './users.ts';

/**
 * Every time a risky-action rule matched (SPEC-RISKY-ACTIONS). It never holds the command, the
 * path or anything typed: only which rule, who, where and when.
 */
export const riskEvents = sqliteTable(
	'risk_events',
	{
		id: text().primaryKey(),
		userId: text()
			.notNull()
			.references(() => users.id),
		/** Null when the action names no single machine. */
		machineId: text(),
		way: text({ enum: ['command', 'assistant', 'file', 'terminal'] }).notNull(),
		/** The rule's id: a built-in one's name, or an added one's id. */
		rule: text().notNull(),
		level: text({ enum: ['watch', 'hold'] }).notNull(),
		outcome: text({
			enum: ['watched', 'held', 'approved', 'denied', 'expired', 'cancelled']
		}).notNull(),
		ip: text().notNull(),
		at: integer({ mode: 'timestamp_ms' }).notNull()
	},
	(table) => [
		index('risk_events_user').on(table.userId, table.at),
		index('risk_events_at').on(table.at)
	]
);

/**
 * What an admin changed about the rules: another level for a built-in one (`phrase` is null), or
 * a rule of their own, which matches a plain phrase and never a pattern.
 */
export const riskRules = sqliteTable('risk_rules', {
	id: text().primaryKey(),
	name: text().notNull(),
	phrase: text(),
	level: text({ enum: ['off', 'watch', 'hold'] }).notNull(),
	updatedAt: integer({ mode: 'timestamp_ms' }).notNull(),
	updatedBy: text()
		.notNull()
		.references(() => users.id)
});

/** Saved commands an admin allows whatever the rules say: this version only, so an edit ends it. */
export const riskAllowedCommands = sqliteTable(
	'risk_allowed_commands',
	{
		savedCommandId: text().notNull(),
		version: integer().notNull(),
		allowedAt: integer({ mode: 'timestamp_ms' }).notNull(),
		allowedBy: text()
			.notNull()
			.references(() => users.id)
	},
	(table) => [primaryKey({ columns: [table.savedCommandId, table.version] })]
);

/**
 * A file action waiting for another admin (SPEC-RISKY-ACTIONS "Holding"). An approval lets the
 * person do exactly this once; `digest` is what ties the two together.
 */
export const heldFileActions = sqliteTable(
	'held_file_actions',
	{
		id: text().primaryKey(),
		userId: text()
			.notNull()
			.references(() => users.id),
		machineId: text().notNull(),
		rule: text().notNull(),
		/** What the approver reads: the action and its path. Null once it is decided or expired. */
		description: text(),
		digest: text().notNull(),
		status: text({ enum: ['pending', 'approved', 'used', 'denied', 'expired'] }).notNull(),
		createdAt: integer({ mode: 'timestamp_ms' }).notNull(),
		expiresAt: integer({ mode: 'timestamp_ms' }).notNull(),
		decidedBy: text().references(() => users.id),
		decidedAt: integer({ mode: 'timestamp_ms' }),
		denyNote: text()
	},
	(table) => [
		index('held_file_actions_status').on(table.status, table.expiresAt),
		index('held_file_actions_user').on(table.userId, table.machineId, table.digest)
	]
);

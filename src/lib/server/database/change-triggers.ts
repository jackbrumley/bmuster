import type { AuditKind } from '#lib/domain/activity/activity.ts';
import type { AppDatabase } from './connection.ts';

/**
 * Tells of every change to what people see (SPEC-LIVE LV1). The database connection itself reports
 * it, through temporary triggers on every table, so no code that writes can forget to, and a table
 * added later is covered from the start. Only what is listed here is left out, each for a reason.
 */

/** Tables no page shows, or that grow all the time without any state changing. */
export const UNWATCHED_TABLES: Readonly<Record<string, string>> = {
	__drizzle_migrations: 'the schema itself',
	agent_log_records: 'log lines',
	blocked_attempts: 'the address guard tells of it, at most once a minute',
	oauth_codes: 'one-time codes',
	oauth_tokens: 'replaced all the time',
	security_alert_counts: 'only limits how often an alert goes out',
	server_log_records: 'log lines',
	share_link_failures: 'only limits guessing',
	sign_in_challenges: 'a sign-in under way',
	sign_in_failures: 'only limits guessing',
	support_code_failures: 'only limits guessing'
};

/** Columns that tick while nothing people act on has changed. */
export const UNWATCHED_COLUMNS: Readonly<Record<string, readonly string[]>> = {
	console_sessions: ['last_seen_at'],
	diagnostics_tokens: ['last_used_at', 'last_audited_at'],
	known_devices: ['last_seen_at'],
	log_forwarding: ['last_sent_at', 'position'],
	machine_checks: ['checked_at'],
	machine_inventory: ['updated_at', 'data'],
	machine_local_pages: ['reported_at'],
	machine_status: ['cpu_percent', 'memory_used_bytes', 'uptime_seconds', 'updated_at'],
	machine_storage: ['drives', 'reported_at'],
	machines: ['last_request_ms', 'last_seen_at', 'last_user_seen_at', 'local_events_seq'],
	oauth_grants: ['last_used_at'],
	totp_authenticators: ['last_used_step']
};

/** An assistant used again after this long shows as connected again (SPEC-MCP M15). */
const USED_AGAIN_MS = 5 * 60_000;

/**
 * What pages show of a machine's drives: how full each is, in whole percent, and its scan. The exact
 * free space moves with every check-in and would keep every page loading.
 */
const drivesShown = (row: 'OLD' | 'NEW'): string => `(
	SELECT group_concat(
		json_extract(value, '$.mount') || ' ' ||
		CAST(100.0 * (json_extract(value, '$.sizeBytes') - json_extract(value, '$.freeBytes')) /
			max(json_extract(value, '$.sizeBytes'), 1) AS INTEGER) || ' ' ||
		json_extract(value, '$.scanning.kind') || ' ' ||
		coalesce(json_extract(value, '$.lastScan.finishedAtMs'), '')
	) FROM json_each(${row}.drives)
)`;

const EXTRA_CONDITIONS: Readonly<Record<string, string>> = {
	oauth_grants: `coalesce(NEW.last_used_at - OLD.last_used_at > ${String(USED_AGAIN_MS)}, 1)`,
	machine_storage: `${drivesShown('OLD')} IS NOT ${drivesShown('NEW')}`
};

/** Reading that is written down in Activity: a page that reads would set itself loading again. */
const READING = [
	'agent-logs-viewed',
	'agent-sessions-viewed',
	'diagnostics-token-used',
	'server-logs-viewed'
] as const satisfies readonly AuditKind[];

const NEW_ROW_CONDITIONS: Readonly<Record<string, string>> = {
	audit_entries: `NEW.kind NOT IN (${READING.map((kind) => `'${kind}'`).join(', ')})`
};

const FUNCTION = 'bmuster_changed';

const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/** What changed between the old and the new row; every column not left out counts. */
function condition(client: AppDatabase['$client'], table: string): string {
	const left = new Set(UNWATCHED_COLUMNS[table] ?? []);
	const columns = client
		.prepare<[string], { name: string }>('SELECT name FROM pragma_table_info(?)')
		.all(table)
		.filter(({ name }) => !left.has(name))
		.map(({ name }) => `OLD.${quoted(name)} IS NOT NEW.${quoted(name)}`);
	const extra = EXTRA_CONDITIONS[table];
	return [...columns, ...(extra === undefined ? [] : [extra])].join(' OR ');
}

/**
 * Calls `changed` inside the write that changes something, so it may only note it: the write can
 * still be undone, and nobody else can see it yet.
 */
export function watchChanges(database: AppDatabase, changed: () => void): void {
	const client = database.$client;
	client.function(FUNCTION, () => {
		changed();
		return null;
	});
	const tables = client
		.prepare<[], { name: string }>(
			"SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
		)
		.all()
		.filter(({ name }) => !(name in UNWATCHED_TABLES));
	for (const { name } of tables) {
		for (const [event, when] of [
			['INSERT', name in NEW_ROW_CONDITIONS ? `WHEN ${NEW_ROW_CONDITIONS[name] ?? ''}` : ''],
			['DELETE', ''],
			['UPDATE', `WHEN ${condition(client, name)}`]
		]) {
			client.exec(
				`CREATE TEMP TRIGGER ${quoted(`changed_${name}_${event ?? ''}`)} AFTER ${event ?? ''}
				ON main.${quoted(name)} ${when ?? ''} BEGIN SELECT ${FUNCTION}(); END`
			);
		}
	}
}

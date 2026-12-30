/**
 * How the nightly database copies are going (SPEC-ADMIN-SAFETY part 4), for the notice admins see
 * on every page and the Recovery panel. Browser-safe.
 */
export type BackupHealth =
	/** Turned off on purpose (BMUSTER_BACKUP_KEEP=0). */
	| { kind: 'off' }
	/** `newestIso` is null on a new server whose first night has not come. */
	| { kind: 'fine'; newestIso: string | null }
	/** The last try failed. */
	| { kind: 'failed'; reason: string; atIso: string; newestIso: string | null; folder: string }
	/** No copy for two days, whatever the reason: nobody tried, or this process does not know. */
	| { kind: 'missing'; newestIso: string | null; folder: string; time: string };

/** When the newest copy was made, or null when there is none to tell of. */
export function newestCopyIso(health: BackupHealth | null): string | null {
	return health === null || health.kind === 'off' ? null : health.newestIso;
}

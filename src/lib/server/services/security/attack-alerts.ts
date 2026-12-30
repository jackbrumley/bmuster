import { eq } from 'drizzle-orm';
import type { AttackAlert, SecurityChange } from '#lib/domain/notifications/security-alerts.ts';
import type { SettingKey } from '#lib/domain/settings/settings-definitions.ts';
import type { Queryable } from '../../database/connection.ts';
import { securityAlertCounts } from '../../database/schema.ts';
import { alertAdmins, type AlertSource } from '../notifications/security-alerts.ts';
import { getSetting } from '../settings/settings.ts';

/**
 * Alerts about attacks (SPEC-SECURITY-TAB 5): **security work**. Unlike a security change, a
 * stranger decides how many of these there are. So each kind has a switch, and goes out once an
 * hour at most; the next one says how many there were in between.
 */
const EVERY_MS = 60 * 60_000;

function switchOf(alert: AttackAlert): Extract<SettingKey, `alert${string}`> {
	switch (alert.kind) {
		case 'sign-in-paused':
			return 'alertSignInPaused';
		case 'address-blocked':
			return 'alertAddressBlocked';
		case 'new-device':
			return 'alertNewDevice';
		case 'attack-burst':
			return 'alertAttackBurst';
	}
}

export function alertAttack(
	database: Queryable,
	alert: AttackAlert,
	source: AlertSource,
	now: number
): void {
	if (!getSetting(database, switchOf(alert))) {
		return;
	}
	const counted = eq(securityAlertCounts.kind, alert.kind);
	const last = database.select().from(securityAlertCounts).where(counted).get();
	if (last !== undefined && now - last.alertedAt.getTime() < EVERY_MS) {
		database
			.update(securityAlertCounts)
			.set({ since: last.since + 1 })
			.where(counted)
			.run();
		return;
	}
	const row = { alertedAt: new Date(now), since: 0 };
	database
		.insert(securityAlertCounts)
		.values({ kind: alert.kind, ...row })
		.onConflictDoUpdate({ target: securityAlertCounts.kind, set: row })
		.run();
	const change: SecurityChange = { kind: 'attack', alert, unreported: last?.since ?? 0 };
	alertAdmins(database, change, source, now);
}

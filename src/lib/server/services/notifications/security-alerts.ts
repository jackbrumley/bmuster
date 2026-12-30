import { and, desc, eq, isNull, lt, lte } from 'drizzle-orm';
import {
	securityChangeText,
	type SecurityAlertView,
	type SecurityChange
} from '#lib/domain/notifications/security-alerts.ts';
import { securityAlerts, users } from '../../database/schema.ts';
import type { Queryable } from '../../database/connection.ts';
import { enqueueEmail } from '../email/email-queue.ts';
import { newDeviceEmail, securityAlertEmail } from '../email/templates.ts';
import { serverLog } from '../logs/server-log.ts';
import { emailReadiness, readEmailSettings } from '../settings/email-settings.ts';

/**
 * Security alerts (SPEC-SECURITY-HARDENING A9): **security work**. Every enabled admin is told
 * in the console, the one who made the change included, and by email when email is set up. So a
 * stolen admin session cannot quietly add an admin or move the sign-in somewhere else.
 *
 * Call `alertAdmins` in the transaction that makes the change: the alerts and queued emails are
 * kept exactly when the change is. The email worker sends them afterwards. An alert that cannot
 * be written is logged and never undoes or blocks the change.
 */

/** Who made a change from the console, and the address they came from. */
export type ChangedBy = { userId: string; ip: string };

export type AlertSource =
	| ({ kind: 'user' } & ChangedBy)
	| { kind: 'command-line' }
	/** Nobody signed in did it: the server noticed it, from this address. */
	| { kind: 'stranger'; ip: string }
	/** The server noticed it, from many addresses or one the text names. */
	| { kind: 'server' };

const KEEP_MS = 90 * 24 * 60 * 60_000;

function sourceText(database: Queryable, source: AlertSource): string {
	switch (source.kind) {
		case 'command-line':
			return 'the server command line';
		case 'stranger':
			return `someone from ${source.ip}`;
		case 'server':
			return 'BMuster itself';
		case 'user':
			break;
	}
	const row = database
		.select({ name: users.name })
		.from(users)
		.where(eq(users.id, source.userId))
		.get();
	return `${row?.name ?? 'An unknown person'} from ${source.ip}`;
}

/** Something to look into, rather than a change somebody made. */
function isAttack(change: SecurityChange): boolean {
	return ['attack', 'risky-action', 'account-paused', 'account-signed-out'].includes(change.kind);
}

export function alertAdmins(
	database: Queryable,
	change: SecurityChange,
	source: AlertSource,
	now: number
): void {
	try {
		// A savepoint: half an alert is never kept, and the change around it is untouched.
		database.transaction((transaction) => {
			writeAlerts(transaction, change, source, now);
		});
	} catch (caught) {
		serverLog(
			'error',
			'auth',
			`Could not alert the admins of a security change (${change.kind}): ${String(caught)}`
		);
	}
}

function writeAlerts(
	database: Queryable,
	change: SecurityChange,
	source: AlertSource,
	now: number
): void {
	const at = new Date(now);
	const summary = securityChangeText(change);
	const madeBy = sourceText(database, source);
	const admins = database
		.select({ id: users.id, email: users.email })
		.from(users)
		.where(and(eq(users.role, 'admin'), isNull(users.disabledAt), isNull(users.pausedAt)))
		.all();
	database
		.delete(securityAlerts)
		.where(lt(securityAlerts.at, new Date(now - KEEP_MS)))
		.run();
	for (const admin of admins) {
		database
			.insert(securityAlerts)
			.values({ id: crypto.randomUUID(), userId: admin.id, summary, madeBy, at })
			.run();
	}
	if (emailReadiness(database).kind !== 'ready') {
		return;
	}
	const { consoleUrl } = readEmailSettings(database);
	const about = isAttack(change) ? ('attack' as const) : ('change' as const);
	const facts = { about, summary, madeBy, atIso: at.toISOString(), consoleUrl };
	const send = (to: string, reader: 'admin' | 'old-address') => {
		enqueueEmail(
			database,
			{ kind: 'notification', to, email: securityAlertEmail(facts, reader) },
			{ kind: 'plain' },
			now
		);
	};
	for (const admin of admins) {
		send(admin.email, 'admin');
	}
	// The owner may no longer read the new address, or never have asked for it.
	if (change.kind === 'email-changed' && !admins.some((admin) => admin.email === change.from)) {
		send(change.from, 'old-address');
	}
}

/** Tells the person themselves, by email: their own sign-ins are few, so every one is told. */
export function tellOfNewDevice(
	database: Queryable,
	person: { email: string },
	ip: string,
	now: number
): void {
	if (emailReadiness(database).kind !== 'ready') {
		return;
	}
	const { consoleUrl } = readEmailSettings(database);
	enqueueEmail(
		database,
		{
			kind: 'notification',
			to: person.email,
			email: newDeviceEmail({ ip, atIso: new Date(now).toISOString(), consoleUrl })
		},
		{ kind: 'plain' },
		now
	);
}

/** The alerts this admin has not dismissed, newest first. */
export function unseenAlerts(database: Queryable, userId: string): SecurityAlertView[] {
	return database
		.select()
		.from(securityAlerts)
		.where(and(eq(securityAlerts.userId, userId), isNull(securityAlerts.seenAt)))
		.orderBy(desc(securityAlerts.at))
		.limit(20)
		.all()
		.map((row) => ({
			id: row.id,
			summary: row.summary,
			madeBy: row.madeBy,
			atIso: row.at.toISOString()
		}));
}

/** Dismisses the alerts up to the newest one shown; one that arrived since still shows. */
export function dismissAlerts(
	database: Queryable,
	userId: string,
	upToIso: string,
	now: number
): void {
	database
		.update(securityAlerts)
		.set({ seenAt: new Date(now) })
		.where(
			and(
				eq(securityAlerts.userId, userId),
				isNull(securityAlerts.seenAt),
				lte(securityAlerts.at, new Date(upToIso))
			)
		)
		.run();
}

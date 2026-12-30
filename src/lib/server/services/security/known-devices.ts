import { and, asc, eq, inArray } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import type { AppDatabase } from '../../database/connection.ts';
import { knownDevices, users } from '../../database/schema.ts';
import { recordAudit } from '../audit/audit.ts';
import { tellOfNewDevice } from '../notifications/security-alerts.ts';
import { getSetting } from '../settings/settings.ts';
import { alertAttack } from './attack-alerts.ts';

/**
 * Notices a sign-in from a browser the person has not used here (SPEC-SECURITY-TAB 6): **security
 * work**. The cookie is random and says nothing about anybody; the database keeps its SHA-256. It
 * proves nothing and opens nothing: it only decides whether a sign-in is worth telling about.
 */
export const DEVICE_COOKIE = 'bmuster_device';
/** As long as browsers keep a cookie at most. */
export const DEVICE_COOKIE_SECONDS = 400 * 24 * 60 * 60;
/** More than anyone uses; past it the one unused for longest is forgotten. */
const MAX_DEVICES = 30;
const TOKEN = /^[\w-]{43}$/;

const hashOf = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

/**
 * Remembers the browser of a sign-in that has just finished, and returns the token its cookie is
 * to hold. Someone's first one is only remembered: after an update nobody has any yet.
 */
export function rememberDevice(
	database: AppDatabase,
	userId: string,
	cookie: string | undefined,
	client: { ip: string; userAgent: string },
	now: number
): string {
	const token =
		cookie !== undefined && TOKEN.test(cookie) ? cookie : randomBytes(32).toString('base64url');
	const tokenHash = hashOf(token);
	database.transaction((transaction) => {
		const devices = transaction
			.select()
			.from(knownDevices)
			.where(eq(knownDevices.userId, userId))
			.orderBy(asc(knownDevices.lastSeenAt))
			.all();
		const known = devices.find((device) => device.tokenHash === tokenHash);
		const at = new Date(now);
		if (known !== undefined) {
			transaction
				.update(knownDevices)
				.set({ lastSeenAt: at })
				.where(eq(knownDevices.id, known.id))
				.run();
			return;
		}
		const forgotten = devices.slice(0, Math.max(0, devices.length + 1 - MAX_DEVICES));
		if (forgotten.length > 0) {
			const ids = forgotten.map((device) => device.id);
			transaction.delete(knownDevices).where(inArray(knownDevices.id, ids)).run();
		}
		transaction
			.insert(knownDevices)
			.values({ id: crypto.randomUUID(), userId, tokenHash, firstSeenAt: at, lastSeenAt: at })
			.run();
		const person = transaction
			.select({ name: users.name, email: users.email })
			.from(users)
			.where(eq(users.id, userId))
			.get();
		if (devices.length === 0 || person === undefined) {
			return;
		}
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId },
				kind: 'new-device',
				target: person.email,
				machineId: null,
				detail: { ip: client.ip, browser: client.userAgent.slice(0, 300) }
			},
			now
		);
		alertAttack(
			transaction,
			{ kind: 'new-device', person: person.name },
			{ kind: 'stranger', ip: client.ip },
			now
		);
		if (getSetting(transaction, 'alertNewDevice')) {
			tellOfNewDevice(transaction, person, client.ip, now);
		}
	});
	return token;
}

/** Whether the person began using a new browser within `withinMs`, their very first one aside. */
export function hasNewDevice(
	database: Pick<AppDatabase, 'select'>,
	userId: string,
	withinMs: number,
	now: number
): boolean {
	const [, ...later] = database
		.select({ firstSeenAt: knownDevices.firstSeenAt })
		.from(knownDevices)
		.where(and(eq(knownDevices.userId, userId)))
		.orderBy(asc(knownDevices.firstSeenAt))
		.all();
	return later.some((device) => now - device.firstSeenAt.getTime() < withinMs);
}

import { and, asc, eq, isNull, notInArray } from 'drizzle-orm';
import { z } from 'zod';
import {
	providerMoved,
	SECRET_NEEDED_AGAIN,
	type IdentityProviderView,
	type NewPeopleMode,
	type ProviderKind,
	type SignInProvider
} from '#lib/domain/auth/identity-provider.ts';
import { identityProviders, userIdentities, users } from '../../database/schema.ts';
import type { AppDatabase, Queryable } from '../../database/connection.ts';
import { openSecret, sealSecret } from '../../crypto/secret-box.ts';
import { recordAudit } from '../audit/audit.ts';
import { alertAdmins, type ChangedBy } from '../notifications/security-alerts.ts';

/**
 * OpenID Connect providers (SPEC-SIGN-IN S9). The client secret is sealed
 * with SECRETS_KEY (AES-256-GCM) and is write-only: views say only whether
 * one is set. Only the sign-in flow opens it.
 */
type ProviderRow = typeof identityProviders.$inferSelect;

export type ProviderFields = {
	name: string;
	kind: ProviderKind;
	issuer: string;
	clientId: string;
	scopes: string[];
	newPeople: NewPeopleMode;
	enabled: boolean;
};

/** A provider with its secret opened, for the sign-in flow only. */
export type ProviderForSignIn = ProviderFields & { id: string; clientSecret: string };

const scopesSchema = z.array(z.string());

function parseScopes(row: ProviderRow): string[] {
	return scopesSchema.parse(JSON.parse(row.scopes));
}

function toView(row: ProviderRow): IdentityProviderView {
	return {
		id: row.id,
		name: row.name,
		kind: row.kind,
		issuer: row.issuer,
		clientId: row.clientId,
		hasClientSecret: row.clientSecretSealed !== '',
		scopes: parseScopes(row),
		newPeople: row.newPeople,
		enabled: row.enabled,
		createdIso: row.createdAt.toISOString()
	};
}

export function listProviders(database: Queryable): IdentityProviderView[] {
	return database
		.select()
		.from(identityProviders)
		.orderBy(asc(identityProviders.name))
		.all()
		.map(toView);
}

/** The "Continue with …" buttons: enabled providers only. */
export function signInProviders(database: Queryable): SignInProvider[] {
	return database
		.select({
			id: identityProviders.id,
			name: identityProviders.name,
			kind: identityProviders.kind
		})
		.from(identityProviders)
		.where(eq(identityProviders.enabled, true))
		.orderBy(asc(identityProviders.name))
		.all();
}

/** The enabled providers someone has not linked yet: the Account page's Link buttons. */
export function linkableProviders(
	database: Queryable,
	userId: string
): { id: string; name: string }[] {
	const linked = database
		.select({ providerId: userIdentities.providerId })
		.from(userIdentities)
		.where(eq(userIdentities.userId, userId));
	return database
		.select({ id: identityProviders.id, name: identityProviders.name })
		.from(identityProviders)
		.where(and(eq(identityProviders.enabled, true), notInArray(identityProviders.id, linked)))
		.orderBy(asc(identityProviders.name))
		.all();
}

export function providerForSignIn(
	database: Queryable,
	id: string,
	secretsKey: Buffer
): ProviderForSignIn | undefined {
	const row = database.select().from(identityProviders).where(eq(identityProviders.id, id)).get();
	if (row === undefined) {
		return undefined;
	}
	return {
		id: row.id,
		name: row.name,
		kind: row.kind,
		issuer: row.issuer,
		clientId: row.clientId,
		clientSecret: openSecret(row.clientSecretSealed, secretsKey).toString('utf8'),
		scopes: parseScopes(row),
		newPeople: row.newPeople,
		enabled: row.enabled
	};
}

/**
 * Who could no longer sign in without each enabled provider (SPEC-ADMIN-SAFETY part 3), by
 * provider id: enabled people linked to it, with no password and no other enabled provider.
 */
export function onlyWayIn(database: Queryable): Record<string, string[]> {
	const links = database
		.select({
			providerId: userIdentities.providerId,
			userId: users.id,
			name: users.name
		})
		.from(userIdentities)
		.innerJoin(users, eq(users.id, userIdentities.userId))
		.innerJoin(identityProviders, eq(identityProviders.id, userIdentities.providerId))
		.where(
			and(eq(identityProviders.enabled, true), isNull(users.passwordHash), isNull(users.disabledAt))
		)
		.orderBy(asc(users.name))
		.all();
	const names: Record<string, string[]> = {};
	for (const link of links) {
		const another = links.some(
			(other) => other.userId === link.userId && other.providerId !== link.providerId
		);
		names[link.providerId] = [...(names[link.providerId] ?? []), ...(another ? [] : [link.name])];
	}
	return names;
}

/** What the audit entry says about a provider; never the secret. */
function auditDetail(fields: ProviderFields): Record<string, string> {
	return {
		kind: fields.kind,
		issuer: fields.issuer,
		clientId: fields.clientId,
		newPeople: fields.newPeople,
		enabled: fields.enabled ? 'on' : 'off'
	};
}

export function addProvider(
	database: AppDatabase,
	by: ChangedBy,
	fields: ProviderFields & { clientSecret: string },
	secretsKey: Buffer,
	now: number
): IdentityProviderView {
	return database.transaction((transaction) => {
		const row: ProviderRow = {
			id: crypto.randomUUID(),
			name: fields.name,
			kind: fields.kind,
			issuer: fields.issuer,
			clientId: fields.clientId,
			clientSecretSealed: sealSecret(Buffer.from(fields.clientSecret, 'utf8'), secretsKey),
			scopes: JSON.stringify(fields.scopes),
			newPeople: fields.newPeople,
			enabled: fields.enabled,
			createdAt: new Date(now)
		};
		transaction.insert(identityProviders).values(row).run();
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: by.userId },
				kind: 'provider-added',
				target: row.name,
				machineId: null,
				detail: auditDetail(fields)
			},
			now
		);
		alertAdmins(
			transaction,
			{ kind: 'provider-added', provider: row.name },
			{ kind: 'user', ...by },
			now
		);
		return toView(row);
	});
}

export type SecretChange = { kind: 'keep' } | { kind: 'replace'; value: string };

export type ProviderChange =
	| { kind: 'done'; provider: IdentityProviderView }
	| { kind: 'not-found' }
	| { kind: 'refused'; message: string };

/** The saved client secret stays only while the issuer and client id do (SPEC-SECURITY-HARDENING A1). */
export function updateProvider(
	database: AppDatabase,
	by: ChangedBy,
	id: string,
	fields: ProviderFields & { clientSecret: SecretChange },
	secretsKey: Buffer,
	now: number
): ProviderChange {
	return database.transaction((transaction) => {
		const existing = transaction
			.select()
			.from(identityProviders)
			.where(eq(identityProviders.id, id))
			.get();
		if (existing === undefined) {
			return { kind: 'not-found' };
		}
		if (fields.clientSecret.kind === 'keep' && providerMoved(existing, fields)) {
			return { kind: 'refused', message: SECRET_NEEDED_AGAIN };
		}
		const secret =
			fields.clientSecret.kind === 'replace'
				? sealSecret(Buffer.from(fields.clientSecret.value, 'utf8'), secretsKey)
				: existing.clientSecretSealed;
		transaction
			.update(identityProviders)
			.set({
				name: fields.name,
				kind: fields.kind,
				issuer: fields.issuer,
				clientId: fields.clientId,
				clientSecretSealed: secret,
				scopes: JSON.stringify(fields.scopes),
				newPeople: fields.newPeople,
				enabled: fields.enabled
			})
			.where(eq(identityProviders.id, id))
			.run();
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: by.userId },
				kind: 'provider-changed',
				target: fields.name,
				machineId: null,
				detail: {
					...auditDetail(fields),
					clientSecret: fields.clientSecret.kind === 'replace' ? 'replaced' : 'kept'
				}
			},
			now
		);
		const updated = transaction
			.select()
			.from(identityProviders)
			.where(eq(identityProviders.id, id))
			.get();
		alertAdmins(
			transaction,
			{ kind: 'provider-changed', provider: fields.name },
			{ kind: 'user', ...by },
			now
		);
		return updated === undefined
			? { kind: 'not-found' }
			: { kind: 'done', provider: toView(updated) };
	});
}

/** Deletes a provider and the account links made through it (people keep their accounts). */
export function deleteProvider(
	database: AppDatabase,
	by: ChangedBy,
	id: string,
	now: number
): boolean {
	return database.transaction((transaction) => {
		const existing = transaction
			.select()
			.from(identityProviders)
			.where(eq(identityProviders.id, id))
			.get();
		if (existing === undefined) {
			return false;
		}
		transaction.delete(identityProviders).where(eq(identityProviders.id, id)).run();
		recordAudit(
			transaction,
			{
				actor: { kind: 'user', userId: by.userId },
				kind: 'provider-deleted',
				target: existing.name,
				machineId: null,
				detail: { kind: existing.kind, issuer: existing.issuer }
			},
			now
		);
		alertAdmins(
			transaction,
			{ kind: 'provider-deleted', provider: existing.name },
			{ kind: 'user', ...by },
			now
		);
		return true;
	});
}

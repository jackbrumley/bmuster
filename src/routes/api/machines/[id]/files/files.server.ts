import type { RequestEvent } from '@sveltejs/kit';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import { database } from '#lib/server/database/app-database.ts';
import { env } from '#lib/server/env.ts';
import { refusalReply } from '#lib/server/guards/rechecked.ts';
import { SESSION_COOKIE } from '#lib/server/services/auth/sessions.ts';
import { filesChannels } from '#lib/server/services/sessions/files-channel.ts';
import type { FilesContext, FilesOutcome } from '#lib/server/services/sessions/files.ts';
import { sessionRelay } from '#lib/server/services/sessions/relay.ts';

/** What every files route passes to the files service (SPEC-FILES). */
export function filesContext(event: RequestEvent<{ id: string }>, user: ConsoleUser): FilesContext {
	return {
		database,
		relay: sessionRelay(),
		channels: filesChannels(),
		secretsKey: env.secretsKey,
		user,
		caller: { kind: 'console', sessionToken: event.cookies.get(SESSION_COOKIE) ?? '' },
		machineId: event.params.id,
		ip: event.getClientAddress(),
		now: Date.now()
	};
}

/** The value as JSON, or the refusal's status and message. */
export function filesReply<T>(outcome: FilesOutcome<T>): Response {
	return outcome.kind === 'ok' ? Response.json(outcome.value) : refusalReply(outcome);
}

/** A query parameter that must be there. */
export function queryValue(event: RequestEvent, name: string): string {
	return event.url.searchParams.get(name) ?? '';
}

import { error, fail, redirect, type ActionFailure } from '@sveltejs/kit';
import { recheckSchema, type RecheckRequest } from '#lib/schemas/auth/recheck.ts';
import { authorizeParamsSchema, type AuthorizeParams } from '#lib/schemas/mcp/oauth.ts';
import { database } from '#lib/server/database/app-database.ts';
import { env } from '#lib/server/env.ts';
import { page } from '#lib/server/guards/page.ts';
import { FORM_ACTION_HEADER } from '#lib/server/hooks/security-headers.ts';
import { consentProof, recheckRefusal } from '#lib/server/services/auth/recheck.ts';
import { SESSION_COOKIE } from '#lib/server/services/auth/sessions.ts';
import { consentView, decideConsent } from '#lib/server/services/oauth/authorize.ts';
import { oauthLog } from '#lib/server/services/oauth/oauth-log.ts';
import { safeFetchJson } from '#lib/server/services/oauth/safe-fetch.ts';
import type { Actions, PageServerLoad } from './$types';

/**
 * The consent screen (SPEC-MCP M7): GET shows who is asking and what it may do; Allow and Cancel
 * post to an address that carries the same request, which is checked again from scratch. Allow
 * also takes the person's password or authenticator code (SPEC-RECHECK A3). Behind a console
 * session, with the origin check every console form gets.
 */

const FIELDS = [
	'response_type',
	'client_id',
	'redirect_uri',
	'code_challenge',
	'code_challenge_method',
	'state',
	'resource',
	'scope'
] as const;

function paramsFrom(read: (name: string) => string | null): AuthorizeParams {
	const raw: Record<string, string> = {};
	for (const name of FIELDS) {
		const value = read(name);
		if (value !== null) raw[name] = value;
	}
	const parsed = authorizeParamsSchema.safeParse(raw);
	if (!parsed.success) {
		const fields = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
		oauthLog(
			'info',
			'authorize',
			`refused on the page (400): fields too long: ${fields}`,
			{
				client: raw['client_id'] ?? null,
				redirectUri: raw['redirect_uri'] ?? null,
				authMethod: null
			},
			Date.now()
		);
		error(400, 'This sign-in request is not valid.');
	}
	return parsed.data;
}

/**
 * Sends the browser back to the assistant. The location is the client's own registered redirect
 * URI (checked before any redirect is made), so only its origin is allowed.
 */
function backToAssistant(location: string): never {
	redirect(303, location, { external: [new URL(location).origin] });
}

/** The request again, for the forms' address: `load` reads it there after a refused attempt too. */
function requestQuery(params: AuthorizeParams): string {
	const query = new URLSearchParams();
	for (const name of FIELDS) {
		const value = params[name];
		if (value !== undefined) {
			query.set(name, value);
		}
	}
	return query.toString();
}

const paramsOf = (url: URL): AuthorizeParams => paramsFrom((name) => url.searchParams.get(name));

export const load: PageServerLoad = page.oauth(async ({ url, setHeaders, cookies }, { user }) => {
	const params = paramsOf(url);
	const now = Date.now();
	const view = await consentView(database, user.id, params, url.origin, safeFetchJson, now);
	if (view.kind === 'redirect') {
		backToAssistant(view.location);
	}
	if (view.kind === 'ask' || view.kind === 'not-allowed') {
		// Allow and Cancel redirect to the assistant, which form-action must permit (S20).
		setHeaders({ [FORM_ACTION_HEADER]: view.formTarget });
	}
	const sessionToken = cookies.get(SESSION_COOKIE) ?? '';
	return {
		view,
		request: requestQuery(params),
		userName: user.name,
		proof: consentProof(database, { user, sessionToken }, now)
	};
});

type Refused =
	| { kind: 'not-allowed'; assistantName: string }
	| { kind: 'invalid' | 'recheck' | 'paused'; message: string };

async function decide(url: URL, userId: string, allow: boolean): Promise<ActionFailure<Refused>> {
	const decision = await decideConsent(
		database,
		{ userId, allow, params: paramsOf(url) },
		url.origin,
		safeFetchJson,
		Date.now()
	);
	switch (decision.kind) {
		case 'redirect':
			return backToAssistant(decision.location);
		case 'invalid':
			return fail(400, { kind: 'invalid', message: decision.message });
		case 'not-allowed':
			return fail(403, { kind: 'not-allowed', assistantName: decision.assistant.name });
	}
}

/** What was typed beside Allow. Only ever checked: it is never logged or sent back. */
function answerIn(form: FormData): RecheckRequest {
	const password = form.get('password');
	const code = form.get('code');
	const given = recheckSchema.safeParse(
		typeof code === 'string' ? { kind: 'code', code: code.trim() } : { kind: 'password', password }
	);
	return given.success ? given.data : { kind: 'none' };
}

export const actions = {
	/** A security change: it lets the assistant act as this person from now on (SPEC-RECHECK A3). */
	allow: page.oauth(async (event, { user }): Promise<ActionFailure<Refused>> => {
		const refusal = await recheckRefusal(
			{
				database,
				secretsKey: env.secretsKey,
				user,
				sessionToken: event.cookies.get(SESSION_COOKIE) ?? '',
				ip: event.getClientAddress(),
				now: Date.now()
			},
			'consent',
			answerIn(await event.request.formData())
		);
		if (refusal !== undefined) {
			const kind = refusal.kind === 'recheck' ? 'recheck' : 'paused';
			return fail(refusal.status, { kind, message: refusal.message });
		}
		return decide(event.url, user.id, true);
	}),
	/** Never asks: it gives nothing away. */
	cancel: page.oauth(({ url }, { user }) => decide(url, user.id, false))
} satisfies Actions;

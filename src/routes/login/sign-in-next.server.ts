import { redirect, type Cookies, type RequestEvent } from '@sveltejs/kit';
import { resolve } from '$app/paths';
import { database } from '#lib/server/database/app-database.ts';
import { signInClient } from '#lib/server/services/auth/client.ts';
import {
	SESSION_COOKIE,
	sessionCookieOptions,
	type StartedSession
} from '#lib/server/services/auth/sessions.ts';
import {
	CHALLENGE_COOKIE,
	challengeCookieOptions
} from '#lib/server/services/auth/sign-in-challenges.ts';
import type { SignInNext } from '#lib/server/services/auth/sign-in-steps.ts';
import {
	DEVICE_COOKIE,
	DEVICE_COOKIE_SECONDS,
	rememberDevice
} from '#lib/server/services/security/known-devices.ts';

/**
 * Every finished sign-in ends here: the session's cookie, and the one that recognises this browser
 * next time (SPEC-SECURITY-TAB 6).
 */
export function keepSession(
	event: Pick<RequestEvent, 'cookies' | 'request' | 'getClientAddress'>,
	session: StartedSession
): void {
	event.cookies.set(SESSION_COOKIE, session.token, sessionCookieOptions(session.expiresAt));
	const device = rememberDevice(
		database,
		session.userId,
		event.cookies.get(DEVICE_COOKIE),
		signInClient(event),
		Date.now()
	);
	event.cookies.set(DEVICE_COOKIE, device, {
		path: '/',
		httpOnly: true,
		secure: true,
		sameSite: 'lax',
		maxAge: DEVICE_COOKIE_SECONDS
	});
}

/**
 * After a right password (sign-in, first-run setup, an invitation) or a provider's callback: the session cookie and the
 * page they asked for, or the challenge cookie and the two-factor step (SPEC-TWO-FACTOR 2.3).
 * `returnTo` must already be a safe same-origin path.
 */
export function continueSignIn(
	event: Pick<RequestEvent, 'cookies' | 'request' | 'getClientAddress'>,
	next: SignInNext,
	returnTo: string
): never {
	if (next.kind === 'session') {
		keepSession(event, next.session);
		redirect(303, returnTo);
	}
	event.cookies.set(
		CHALLENGE_COOKIE,
		next.challenge.token,
		challengeCookieOptions(next.challenge.expiresAt)
	);
	const step =
		next.challenge.step === 'code'
			? resolve('/login/two-factor')
			: resolve('/login/two-factor/set-up');
	redirect(303, `${step}?${new URLSearchParams({ returnTo }).toString()}`);
}

/** Where a step page sends someone whose challenge has run out. */
export function timedOut(cookies: Cookies): never {
	cookies.delete(CHALLENGE_COOKIE, { path: '/login' });
	redirect(303, `${resolve('/login')}?${new URLSearchParams({ timedOut: '1' }).toString()}`);
}

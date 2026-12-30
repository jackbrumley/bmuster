import type { Queryable } from '../../database/connection.ts';
import { noteRefusal } from '../limits/refusals.ts';
import { alertAttack } from '../security/attack-alerts.ts';
import { pauseAudited, type Attempt, type Pause } from './sign-in-limits.ts';

/**
 * A try refused because its account or address is paused (SPEC-SECURITY-TAB 2 and 5): **security
 * work**. Every one is counted; the pause itself is alerted once, so call this before the pause is
 * audited. Someone already signed in who mistypes is never held against an office's address.
 */
export function notePaused(
	database: Queryable,
	attempt: { email: string; ip: string; counter: Attempt['counter'] },
	pause: Extract<Pause, { kind: 'paused' }>,
	now: number
): void {
	const signingIn = attempt.counter === 'sign-in';
	noteRefusal({
		address: attempt.ip,
		kind: pause.by === 'address' ? 'address-paused' : 'account-paused',
		path: signingIn ? '/login' : '',
		harmless: !signingIn
	});
	if (!pauseAudited(database, { email: attempt.email, address: attempt.ip }, pause)) {
		alertAttack(
			database,
			{ kind: 'sign-in-paused', email: attempt.email, by: pause.by },
			{ kind: 'stranger', ip: attempt.ip },
			now
		);
	}
}

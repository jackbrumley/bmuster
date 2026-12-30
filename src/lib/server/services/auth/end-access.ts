import type { Queryable } from '../../database/connection.ts';
import { endGrantsOf } from '../oauth/grants.ts';
import { endShareLinksOf } from '../share-links/share-links.ts';
import { revokeDiagnosticsTokensOf } from './diagnostics-tokens.ts';
import { endChallenges } from './sign-in-challenges.ts';

/**
 * What a new password ends besides console sessions (SPEC-SECURITY-HARDENING A4): **security
 * work**. AI assistant access, diagnostics tokens and share links all outlive the browser they
 * were made in, so whoever had the old password could keep a way in through them; so
 * could a sign-in of theirs that still waits for its second step. Called in the
 * transaction that sets the password, by every kind of reset. "Sign out everywhere else" does
 * not call it (SPEC-SIGN-IN S21).
 */
export function endOtherAccess(database: Queryable, userId: string, now: number): void {
	endChallenges(database, userId);
	endGrantsOf(database, userId, now);
	revokeDiagnosticsTokensOf(database, userId, now);
	endShareLinksOf(database, userId, now);
}

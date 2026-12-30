/**
 * Whether an action that needs a recent sign-in (SPEC-COMMANDS C10) can go ahead now, and if
 * not, how the person proves it is them. Browser-safe.
 */
export type SignInCheck =
	| { kind: 'recent' }
	| { kind: 'password' }
	/** Two-factor is on: a code from the authenticator app instead of the password (SPEC-TWO-FACTOR 2.7). */
	| { kind: 'code' }
	/** Signs in only through a provider: a fresh sign-in is the only check BMuster can make. */
	| { kind: 'sign-in-again' };

/**
 * What the confirmation asks for to prove it is still the person: nothing, their password, or
 * a code from their authenticator app when two-factor is on (SPEC-TWO-FACTOR 2.7).
 */
export type RecheckAsk = 'none' | 'password' | 'code';

export function recheckAsk(check: SignInCheck): RecheckAsk {
	switch (check.kind) {
		case 'recent':
		case 'sign-in-again':
			return 'none';
		case 'password':
			return 'password';
		case 'code':
			return 'code';
	}
}

/**
 * What a page that posts a form asks for before a security change, and the words above the box
 * (SPEC-RECHECK A3): pages in the console ask through the shared dialog instead.
 */
export type ChangeProof =
	{ kind: 'none' } | { kind: 'password' | 'code' | 'sign-in-again'; message: string };

/**
 * Why the server held a request back until the person proves it is them (SPEC-RECHECK A5), and how
 * the page carries on. `answer` says where what they type goes: `first`, to the check on its own
 * and then the same request again (opening a session, whose request may be a download or an
 * upload), or `with-request`, in the request itself, so it proves that one change only.
 */
export type RecheckNeeded = {
	ask: 'password' | 'code' | 'sign-in-again';
	answer: 'first' | 'with-request';
};

/** What someone gave to change how they sign in: their current password, or that they have none. */
export type CurrentPassword = { kind: 'password'; password: string } | { kind: 'none-set' };

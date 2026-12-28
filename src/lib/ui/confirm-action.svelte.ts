import type { RecheckAsk } from '#lib/domain/auth/sign-in-check.ts';
import type { RecheckRequest } from '#lib/schemas/auth/recheck.ts';

/**
 * The shared confirmation for anything destructive (AGENTS.md §12): call
 * `confirmAction()`, await the answer, and only then send the request. The
 * one ConfirmDialog in the console frame shows whatever is asked here.
 */
export type ConfirmOptions = {
	title: string;
	message: string;
	confirmLabel: string;
};

/**
 * `text`: the person must type this exactly (e.g. a machine's name) before confirming.
 * `count`: they type a number they can see in the message (how many machines, SPEC-COMMANDS C9).
 */
type TypedCheck =
	{ kind: 'none' } | { kind: 'text'; text: string } | { kind: 'count'; count: number };

/** How the check on who is there is worded: beside the box, and after a wrong answer. */
type RecheckWords = { note: string; error: string | undefined };

/** How the dialog was answered; `recheck` is `none` unless it asked for something. */
export type ConfirmAnswer = { kind: 'no' } | { kind: 'yes'; recheck: RecheckRequest };

type Pending =
	| { kind: 'none' }
	| {
			kind: 'asking';
			options: ConfirmOptions;
			typed: TypedCheck;
			recheck: RecheckAsk;
			words: RecheckWords;
			/** `danger` for what may destroy something; `primary` when it only asks who is there. */
			tone: 'danger' | 'primary';
			answer: (answer: ConfirmAnswer) => void;
	  };

export const confirmation = $state<{ current: Pending }>({ current: { kind: 'none' } });

/** Settles when the question now asked is answered. */
let answered: Promise<unknown> = Promise.resolve();

const PLAIN: RecheckWords = { note: '', error: undefined };

export async function confirmAction(options: ConfirmOptions): Promise<boolean> {
	return (await ask(options, { kind: 'none' }, 'none', PLAIN, 'danger')).kind === 'yes';
}

/**
 * For the most destructive actions: the person types `text` (the thing's name)
 * before the confirm button works. The dialog offers a copy button for it.
 */
export async function confirmByTyping(
	options: ConfirmOptions & { text: string }
): Promise<boolean> {
	return (
		(await ask(options, { kind: 'text', text: options.text }, 'none', PLAIN, 'danger')).kind ===
		'yes'
	);
}

/**
 * Running a command on many machines (SPEC-COMMANDS C9, C10): above a threshold the person types
 * the machine count, and when their sign-in is not recent they give their password (or an
 * authenticator code), in the same dialog. The server checks both again.
 */
export function confirmWithChecks(
	options: ConfirmOptions & { typedCount: number | null; recheck: RecheckAsk }
): Promise<ConfirmAnswer> {
	return ask(
		options,
		options.typedCount === null ? { kind: 'none' } : { kind: 'count', count: options.typedCount },
		options.recheck,
		{ note: ' (you signed in more than 10 minutes ago)', error: undefined },
		'danger'
	);
}

/**
 * Asks who is there, because the server wants to know before it goes on (SPEC-RECHECK A6): the
 * API client calls this, so no page does it for itself. It waits for a question already on the
 * screen, rather than answering it with no. `error` is why the last answer was not accepted.
 */
export async function askWhoIsThere(asked: {
	ask: 'password' | 'code';
	message: string;
	error: string | undefined;
}): Promise<ConfirmAnswer> {
	while (confirmation.current.kind === 'asking') {
		await answered;
	}
	return ask(
		{ title: 'Is it still you?', message: asked.message, confirmLabel: 'Continue' },
		{ kind: 'none' },
		asked.ask,
		{ note: '', error: asked.error },
		'primary'
	);
}

function ask(
	options: ConfirmOptions,
	typed: TypedCheck,
	recheck: RecheckAsk,
	words: RecheckWords,
	tone: 'danger' | 'primary'
): Promise<ConfirmAnswer> {
	if (confirmation.current.kind === 'asking') {
		confirmation.current.answer({ kind: 'no' });
	}
	const answer = new Promise<ConfirmAnswer>((resolve) => {
		confirmation.current = {
			kind: 'asking',
			options,
			typed,
			recheck,
			words,
			tone,
			answer: (given) => {
				confirmation.current = { kind: 'none' };
				resolve(given);
			}
		};
	});
	answered = answer;
	return answer;
}

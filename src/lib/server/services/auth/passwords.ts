import { hash, verify } from '@node-rs/argon2';
import { MIN_PASSWORD_LENGTH } from '#lib/schemas/auth/sign-in.ts';

/**
 * Argon2id password hashes (SPEC-SIGN-IN S2). @node-rs/argon2 uses Argon2id
 * with OWASP's parameters by default; the hash string carries them, so old
 * hashes keep verifying if the defaults change.
 */
/**
 * Hashes are slow and use a lot of memory on purpose, so at most four run at once and the rest
 * wait their turn (SPEC-SECURITY-HARDENING A2): a burst of sign-ins cannot take the server down.
 */
const MAX_AT_ONCE = 4;

/** Past this many waiting, another is refused rather than queued for minutes. */
const MAX_WAITING = 100;

let running = 0;
const waiting: (() => void)[] = [];

async function inTurn<T>(work: () => Promise<T>): Promise<T> {
	if (waiting.length >= MAX_WAITING) {
		throw new Error('Too many passwords are being checked at once. Try again in a minute.');
	}
	if (running >= MAX_AT_ONCE) {
		// Whoever finishes hands its place over, so `running` does not change.
		await new Promise<void>((resolve) => {
			waiting.push(resolve);
		});
	} else {
		running += 1;
	}
	try {
		return await work();
	} finally {
		const next = waiting.shift();
		if (next === undefined) {
			running -= 1;
		} else {
			next();
		}
	}
}

export async function hashPassword(password: string): Promise<string> {
	if (password.length < MIN_PASSWORD_LENGTH) {
		throw new Error(`A password must be at least ${MIN_PASSWORD_LENGTH} characters`);
	}
	return inTurn(() => hash(password));
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
	return inTurn(() => verify(passwordHash, password));
}

/**
 * A real hash of a random password, made once. Checking a password against it
 * when the email is unknown takes as long as a real check, so the reply time
 * does not say whether the account exists.
 */
let decoyHash: Promise<string> | undefined;

export async function verifyDecoy(password: string): Promise<false> {
	decoyHash ??= inTurn(() => hash(crypto.randomUUID() + crypto.randomUUID()));
	const decoy = await decoyHash;
	await inTurn(() => verify(decoy, password));
	return false;
}

import { MIN_PASSWORD_LENGTH } from '#lib/schemas/auth/sign-in.ts';

/**
 * What always protects a BMuster server, for Settings → Security (SPEC-SECURITY-TAB 1). There is
 * no switch: one could only weaken them. Browser-safe, so a number is here only when the module
 * that enforces it is too. Change a line when the code it describes changes.
 */
export const ALWAYS_ON: readonly { id: string; title: string; detail: string }[] = [
	{
		// server/http/request-gate.ts, server/hooks/known-routes.ts
		id: 'gate',
		title: 'Scanners are turned away first',
		detail:
			'Malformed requests, and the addresses scanners try on every site, are refused before BMuster does any work for them.'
	},
	{
		// server/hooks/body-limit.ts
		id: 'size',
		title: 'Requests have a size limit',
		detail:
			'Pages that strangers can reach accept the least. Only sending files to a machine accepts large pieces.'
	},
	{
		// server/hooks/rate-limit.ts
		id: 'rate',
		title: 'Strangers can only ask so often',
		detail:
			'Each address has a limit on signing in, resetting a password, using an invitation, enrolling machines and connecting AI assistants.'
	},
	{
		// server/services/auth/sign-in-limits.ts
		id: 'guessing',
		title: 'Guessing passwords and codes is paused',
		detail:
			'After too many wrong tries, sign-in waits a few minutes, for that account or for that address.'
	},
	{
		// schemas/auth/sign-in.ts, server/services/auth/passwords.ts
		id: 'passwords',
		title: 'Passwords are long and never stored',
		detail: `A password has at least ${String(MIN_PASSWORD_LENGTH)} characters. BMuster keeps only an Argon2id hash of it.`
	},
	{
		// server/services/auth/recheck.ts
		id: 'recheck',
		title: 'Security changes ask who you are',
		detail:
			'A change to people, access, sign-in or these settings asks for your password or code again, and is recorded in Activity.'
	},
	{
		// server/hooks/origin-check.ts
		id: 'origin',
		title: 'Other websites cannot act as you',
		detail: 'A change that another website makes your browser send to the console is refused.'
	},
	{
		// server/hooks/security-headers.ts, server/hooks/content-security-policy.ts
		id: 'headers',
		title: 'Browsers get strict rules',
		detail: 'They run only BMuster’s own scripts, and never show BMuster inside another website.'
	},
	{
		// server/services/agents/agent-auth.ts
		id: 'agents',
		title: 'Machines prove who they are',
		detail:
			'An enrolled machine signs its requests with a key that never leaves it. A changed, old or repeated request is refused.'
	},
	{
		// agent/crates/protocol/src/updates.rs
		id: 'updates',
		title: 'Agent updates are signed',
		detail:
			'An agent installs only a build signed with a release key. This server does not hold that key.'
	},
	{
		// server/crypto/secret-box.ts
		id: 'secrets',
		title: 'Secrets are encrypted',
		detail:
			'Sign-in provider secrets, the email password and authenticator keys are encrypted in the database.'
	}
];

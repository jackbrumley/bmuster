import { afterEach, describe, expect, it } from 'vitest';
import { enrolFakeAgent, testDatabase } from '#tests/helpers/fake-agent.ts';
import { connectAssistant, enableMcp } from '#tests/helpers/mcp.ts';
import { addTestUser, changedBy, CLIENT, NOW, PASSWORD, signedIn } from '#tests/helpers/people.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { agentConnected, agentDisconnected, type LivePeer } from '../agents/live-agents.ts';
import { findGrant } from '../oauth/grants.ts';
import { createRelay, RELAY_LIMITS } from '../sessions/relay.ts';
import { openGuestDesktop } from '../share-links/guest-sessions.ts';
import { createShareLink, resolveShareToken, sweepShareLinks } from '../share-links/share-links.ts';
import { setPassword } from '../users/member-password.ts';
import { setRole, toConsoleUser } from '../users/users.ts';
import { resetAdminPassword } from './admin-reset.ts';
import { authenticateDiagnosticsToken, createDiagnosticsToken } from './diagnostics-tokens.ts';
import { setOwnPassword } from './own-password.ts';
import { createPasswordLink } from './password-links.ts';
import { resetPassword } from './password-reset.ts';
import { signOutOtherSessions, startSession } from './sessions.ts';

/** What each kind of password reset ends besides console sessions (SPEC-SECURITY-HARDENING A4). */

const NEW_PASSWORD = 'a brand new password';
const SECRETS_KEY = Buffer.alloc(32, 5);

const connected: { machineId: string; peer: LivePeer }[] = [];

afterEach(() => {
	for (const { machineId, peer } of connected.splice(0)) {
		agentDisconnected(machineId, peer);
	}
});

/** Ada, an admin with an AI assistant, a diagnostics token and a share link a guest is using. */
async function setUp() {
	const database = testDatabase();
	const ada = await addTestUser(database, {
		email: 'ada@example.com',
		role: 'admin',
		password: PASSWORD
	});
	const kim = await addTestUser(database, {
		email: 'kim@example.com',
		role: 'admin',
		password: PASSWORD
	});
	enableMcp(database, ada.id, [ada.id, kim.id]);
	const relay = createRelay(RELAY_LIMITS);
	const owned = async (who: typeof ada) => {
		const machineId = enrolFakeAgent(database, NOW).machineId;
		const peer: LivePeer = { send: () => undefined, close: () => undefined };
		agentConnected(machineId, peer);
		connected.push({ machineId, peer });
		const { grantId } = await connectAssistant(database, who.id, 'registered', NOW);
		const diagnostics = createDiagnosticsToken(
			database,
			{ name: 'Support', days: 7, userId: who.id },
			NOW
		);
		const link = createShareLink(
			database,
			signedIn(database, toConsoleUser(who)),
			machineId,
			{ recipient: 'Dave', duration: '4h', control: false, files: false },
			NOW
		);
		if (link.kind !== 'created') throw new Error(link.message);
		const resolved = resolveShareToken(database, relay, link.token, NOW);
		if (resolved.kind !== 'active') throw new Error('The link should be active');
		const guest = openGuestDesktop(
			database,
			relay,
			SECRETS_KEY,
			resolved.grant,
			{ mode: 'watch', identity: { name: 'Alex', company: '' } },
			CLIENT,
			NOW
		);
		if (guest.kind !== 'opened') throw new Error(guest.message);
		return () => {
			sweepShareLinks(database, relay, NOW + 1);
			return {
				assistant: findGrant(database, grantId)?.endedAt === null,
				diagnostics:
					authenticateDiagnosticsToken(database, diagnostics.token, NOW + 1).kind === 'valid',
				link: resolveShareToken(database, relay, link.token, NOW + 1).kind === 'active',
				guest: relay.isRunning(guest.reply.sessionId)
			};
		};
	};
	return { database, ada, kim, adas: await owned(ada), kims: await owned(kim) };
}

const ALL_OPEN = { assistant: true, diagnostics: true, link: true, guest: true };
const ALL_ENDED = { assistant: false, diagnostics: false, link: false, guest: false };

type Reset = (database: AppDatabase, adaId: string, kimId: string) => Promise<unknown>;

const RESETS: [string, Reset][] = [
	[
		'her own change',
		(database, adaId) =>
			setOwnPassword(
				database,
				{
					token: startSession(database, adaId, false, CLIENT, NOW).token,
					userId: adaId,
					current: { kind: 'password', password: PASSWORD },
					password: NEW_PASSWORD,
					ip: CLIENT.ip
				},
				NOW + 1
			)
	],
	[
		'the emailed link',
		(database, adaId) => {
			const link = createPasswordLink(database, adaId, 'reset', NOW);
			return resetPassword(database, link.token, NEW_PASSWORD, NOW + 1);
		}
	],
	[
		'the server command line',
		(database) => resetAdminPassword(database, 'ada@example.com', NOW + 1)
	]
];

describe('a new password ends everything opened with the old one', () => {
	it.each(RESETS)(
		'SH4: %s ends AI access, diagnostics tokens and share links',
		async (_how, reset) => {
			const { database, ada, kim, adas, kims } = await setUp();
			expect(adas()).toEqual(ALL_OPEN);
			await reset(database, ada.id, kim.id);
			expect(adas()).toEqual(ALL_ENDED);
			// Nobody else's.
			expect(kims()).toEqual(ALL_OPEN);
		}
	);

	it('SH4: so does an admin resetting a member', async () => {
		const { database, ada, kim, adas, kims } = await setUp();
		// Members make share links too; the diagnostics token is already dead with the role.
		setRole(database, changedBy(ada.id), kim.id, 'member', NOW);
		const before = kims();
		expect(before.assistant).toBe(true);
		await setPassword(database, changedBy(ada.id), kim.id, NEW_PASSWORD, NOW + 1);
		expect(kims()).toEqual(ALL_ENDED);
		expect(adas()).toEqual(ALL_OPEN);
	});

	it('SH4: signing out everywhere else ends none of them (SPEC-SIGN-IN S21)', async () => {
		const { database, ada, adas } = await setUp();
		const { token } = startSession(database, ada.id, false, CLIENT, NOW);
		signOutOtherSessions(database, token, ada, NOW + 1);
		expect(adas()).toEqual(ALL_OPEN);
	});
});

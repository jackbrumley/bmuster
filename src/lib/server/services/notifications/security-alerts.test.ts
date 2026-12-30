import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppDatabase } from '#lib/server/database/connection.ts';
import { CONSOLE_URL, emailSettingsFor, SECRETS_KEY, setUpEmail } from '#tests/helpers/email.ts';
import { testDatabase } from '#tests/helpers/fake-agent.ts';
import { addTestUser, changedBy, NOW, PASSWORD } from '#tests/helpers/people.ts';
import { codeFor, turnOnTwoFactor } from '#tests/helpers/two-factor.ts';
import { emailMessages, securityAlerts, users } from '../../database/schema.ts';
import { resetAdminPassword } from '../auth/admin-reset.ts';
import { addProvider, deleteProvider, updateProvider } from '../auth/identity-providers.ts';
import { resetTwoFactorByAdmin, resetTwoFactorFromHost } from '../auth/two-factor-reset.ts';
import { turnOffTwoFactor } from '../auth/two-factor.ts';
import { serverLog } from '../logs/server-log.ts';
import { stopAllAiAccess } from '../oauth/grants.ts';
import { writeUnattendedAllowed } from '../oauth/mcp-settings.ts';
import { getSetting } from '../settings/settings.ts';
import { setPassword } from '../users/member-password.ts';
import {
	addUser,
	disableUser,
	enableUser,
	findUserById,
	setDetails,
	setRole
} from '../users/users.ts';
import { changeEmailSettings, changeSetting } from './alerted-settings.ts';
import { alertAdmins, dismissAlerts, unseenAlerts } from './security-alerts.ts';

/** Every admin hears about every security change (SPEC-SECURITY-HARDENING A9). */

vi.mock('../logs/server-log.ts', async (original) => ({
	...(await original<object>()),
	serverLog: vi.fn()
}));

const LATER = NOW + 60_000;
const SECRET = 'a-secret-that-must-not-be-told';

const PROVIDER = {
	name: 'Authentik',
	kind: 'authentik' as const,
	issuer: 'https://auth.example.com/',
	clientId: 'bmuster',
	scopes: ['openid'],
	newPeople: 'invited' as const,
	enabled: true
};

/** Ada (who makes the changes) and Kim are admins; Old is a disabled one; Pat is a member. */
async function setUp() {
	const database = testDatabase();
	const person = (email: string, role: 'admin' | 'member') =>
		addTestUser(database, { email, role, password: PASSWORD });
	const ada = await person('ada@example.com', 'admin');
	const kim = await person('kim@example.com', 'admin');
	const old = await person('old@example.com', 'admin');
	const pat = await person('pat@example.com', 'member');
	disableUser(database, changedBy(ada.id), old.id, NOW);
	database.delete(securityAlerts).run();
	setUpEmail(database, ada.id, 2525);
	return { database, ada, kim, old, pat, by: changedBy(ada.id) };
}

type Setup = Awaited<ReturnType<typeof setUp>>;

const alertsOf = (database: AppDatabase) => database.select().from(securityAlerts).all();
const emailsOf = (database: AppDatabase) => database.select().from(emailMessages).all();

afterEach(() => {
	vi.mocked(serverLog).mockClear();
});

const ADA = 'ada from 192.0.2.7';
const COMMAND_LINE = 'the server command line';

type Case = {
	name: string;
	prepare: (setup: Setup) => unknown;
	change: (setup: Setup) => unknown;
	summary: string;
	madeBy: string;
};

const nothing = () => undefined;

const CASES: Case[] = [
	{
		name: 'an admin is added',
		prepare: nothing,
		change: ({ database, by }) =>
			addUser(
				database,
				by,
				{ name: 'Sam', email: 'sam@example.com', role: 'admin', passwordHash: null },
				LATER
			),
		summary: 'Sam was added as an admin.',
		madeBy: ADA
	},
	{
		name: 'a member becomes an admin',
		prepare: nothing,
		change: ({ database, by, pat }) => setRole(database, by, pat.id, 'admin', LATER),
		summary: 'pat was made an admin.',
		madeBy: ADA
	},
	{
		name: 'an admin becomes a member',
		prepare: ({ database, by, pat }) => setRole(database, by, pat.id, 'admin', NOW),
		change: ({ database, by, pat }) => setRole(database, by, pat.id, 'member', LATER),
		summary: 'pat is no longer an admin.',
		madeBy: ADA
	},
	{
		name: 'an admin is disabled',
		prepare: ({ database, by, pat }) => setRole(database, by, pat.id, 'admin', NOW),
		change: ({ database, by, pat }) => disableUser(database, by, pat.id, LATER),
		summary: 'The admin pat was disabled.',
		madeBy: ADA
	},
	{
		name: 'a disabled admin is enabled again',
		prepare: ({ database, by, pat }) => {
			setRole(database, by, pat.id, 'admin', NOW);
			disableUser(database, by, pat.id, NOW);
		},
		change: ({ database, by, pat }) => enableUser(database, by, pat.id, LATER),
		summary: 'The admin pat was enabled again.',
		madeBy: ADA
	},
	{
		name: 'an email address changes',
		prepare: nothing,
		change: ({ database, by, pat }) =>
			setDetails(database, by, pat.id, { name: 'pat', email: 'new@example.com' }, LATER),
		summary: 'The email address of pat changed from pat@example.com to new@example.com.',
		madeBy: ADA
	},
	{
		name: 'an admin resets two-factor',
		prepare: ({ database, pat }) => turnOnTwoFactor(database, pat, NOW),
		change: ({ database, by, pat }) => resetTwoFactorByAdmin(database, by, pat.id, LATER),
		summary: 'Two-factor sign-in was reset for pat.',
		madeBy: ADA
	},
	{
		name: 'the command line resets two-factor',
		prepare: ({ database, pat }) => turnOnTwoFactor(database, pat, NOW),
		change: ({ database, pat }) => resetTwoFactorFromHost(database, pat.email, LATER),
		summary: 'Two-factor sign-in was reset for pat.',
		madeBy: COMMAND_LINE
	},
	{
		name: 'someone turns their own two-factor off',
		prepare: ({ database, pat }) => turnOnTwoFactor(database, pat, NOW),
		change: ({ database, pat }) =>
			turnOffTwoFactor(
				database,
				SECRETS_KEY,
				findUserById(database, pat.id) ?? pat,
				{
					current: { kind: 'password', password: PASSWORD },
					code: codeFor(database, pat.id, LATER)
				},
				'192.0.2.9',
				LATER
			),
		summary: 'pat turned off two-factor sign-in.',
		madeBy: 'pat from 192.0.2.9'
	},
	{
		name: 'an admin resets a password',
		prepare: nothing,
		change: ({ database, by, pat }) => setPassword(database, by, pat.id, SECRET, LATER),
		summary: 'The password of pat was reset.',
		madeBy: ADA
	},
	{
		name: 'the command line resets a password',
		prepare: nothing,
		change: ({ database, kim }) => resetAdminPassword(database, kim.email, LATER),
		summary: 'The password of kim was reset.',
		madeBy: COMMAND_LINE
	},
	{
		name: 'a sign-in provider is added',
		prepare: nothing,
		change: ({ database, by }) =>
			addProvider(database, by, { ...PROVIDER, clientSecret: SECRET }, SECRETS_KEY, LATER),
		summary: 'The sign-in provider Authentik was added.',
		madeBy: ADA
	},
	{
		name: 'a sign-in provider is changed',
		prepare: nothing,
		change: ({ database, by }) => {
			const { id } = addProvider(
				database,
				by,
				{ ...PROVIDER, clientSecret: 'first' },
				SECRETS_KEY,
				NOW
			);
			database.delete(securityAlerts).run();
			database.delete(emailMessages).run();
			updateProvider(
				database,
				by,
				id,
				{ ...PROVIDER, clientSecret: { kind: 'replace', value: SECRET } },
				SECRETS_KEY,
				LATER
			);
		},
		summary: 'The sign-in provider Authentik was changed.',
		madeBy: ADA
	},
	{
		name: 'a sign-in provider is deleted',
		prepare: nothing,
		change: ({ database, by }) => {
			const { id } = addProvider(
				database,
				by,
				{ ...PROVIDER, clientSecret: SECRET },
				SECRETS_KEY,
				NOW
			);
			database.delete(securityAlerts).run();
			database.delete(emailMessages).run();
			deleteProvider(database, by, id, LATER);
		},
		summary: 'The sign-in provider Authentik was deleted.',
		madeBy: ADA
	},
	{
		name: 'a security setting changes',
		prepare: nothing,
		change: ({ database, by }) => changeSetting(database, by, 'twoFactorSignIn', 'admins', LATER),
		summary: 'A setting changed: Two-factor sign-in.',
		madeBy: ADA
	},
	{
		name: 'an email setting changes',
		prepare: nothing,
		change: ({ database, by }) =>
			changeEmailSettings(
				database,
				by,
				{
					...emailSettingsFor(2525),
					smtpHost: 'mail.example.com',
					smtpUsername: 'mailer',
					smtpPassword: { kind: 'replace', value: SECRET }
				},
				SECRETS_KEY,
				LATER
			),
		summary: 'Settings changed: Email: SMTP server, Email: Username, Email: Password.',
		madeBy: ADA
	},
	{
		name: 'AI may run saved commands unasked',
		prepare: nothing,
		change: ({ database, by }) => {
			writeUnattendedAllowed(database, by, true, LATER);
		},
		summary: 'A setting changed: Allow AI to run saved commands without approval.',
		madeBy: ADA
	}
];

describe('SH9: every admin is alerted once', () => {
	it.each(CASES)('SH9: $name', async ({ prepare, change, summary, madeBy }) => {
		const setup = await setUp();
		const { database, ada, kim, pat } = setup;
		await prepare(setup);
		database.delete(securityAlerts).run();
		database.delete(emailMessages).run();
		await change(setup);

		// Both working admins, the one who made the change included; a new admin hears of it too.
		const told = alertsOf(database);
		expect(told.map((alert) => ({ summary: alert.summary, madeBy: alert.madeBy }))).toEqual(
			told.map(() => ({ summary, madeBy }))
		);
		const admins = database
			.select()
			.from(users)
			.all()
			.filter((user) => user.role === 'admin' && user.disabledAt === null);
		expect(told.map((alert) => alert.userId).sort()).toEqual(
			admins.map((admin) => admin.id).sort()
		);
		expect(admins.map((admin) => admin.id)).toEqual(expect.arrayContaining([ada.id, kim.id]));

		const emails = emailsOf(database);
		const oldAddress = summary.startsWith('The email address') ? [pat.email] : [];
		expect(emails.map((email) => email.toAddress).sort()).toEqual(
			[...admins.map((admin) => admin.email), ...oldAddress].sort()
		);
		for (const email of emails) {
			expect(JSON.stringify(email)).toContain(madeBy);
		}
		expect(JSON.stringify([told, emails])).not.toContain(SECRET);
	});

	it('SH9: saving without a change tells nobody', async () => {
		const { database, by, pat } = await setUp();
		changeSetting(database, by, 'twoFactorSignIn', getSetting(database, 'twoFactorSignIn'), LATER);
		changeEmailSettings(database, by, emailSettingsFor(2525), SECRETS_KEY, LATER);
		setRole(database, by, pat.id, 'member', LATER);
		setDetails(database, by, pat.id, { name: 'Patricia', email: pat.email }, LATER);
		addUser(
			database,
			by,
			{ name: 'Mo', email: 'mo@example.com', role: 'member', passwordHash: null },
			LATER
		);
		expect(alertsOf(database)).toEqual([]);
	});

	it('SH9: a refused change tells nobody', async () => {
		const { database, by, ada } = await setUp();
		expect(resetTwoFactorByAdmin(database, by, ada.id, LATER).kind).toBe('refused');
		expect((await setPassword(database, by, ada.id, SECRET, LATER)).kind).toBe('refused');
		expect(alertsOf(database)).toEqual([]);
	});

	it('SH9: without email set up, the console still tells them', async () => {
		const { database, by, pat } = await setUp();
		changeEmailSettings(
			database,
			by,
			{ ...emailSettingsFor(2525), enabled: false },
			SECRETS_KEY,
			LATER
		);
		database.delete(securityAlerts).run();
		database.delete(emailMessages).run();
		setRole(database, by, pat.id, 'admin', LATER);
		expect(alertsOf(database)).toHaveLength(3);
		expect(emailsOf(database)).toEqual([]);
	});

	it('SH9: an alert that cannot be written is logged and never undoes the change', async () => {
		const { database, by, pat } = await setUp();
		// The queue refuses every email, after the console alerts were written.
		database.run(
			"CREATE TRIGGER refuse BEFORE INSERT ON email_messages BEGIN SELECT RAISE(ABORT, 'disk full'); END"
		);
		expect(setRole(database, by, pat.id, 'admin', LATER).kind).toBe('done');
		expect(findUserById(database, pat.id)?.role).toBe('admin');
		expect(alertsOf(database)).toEqual([]);
		expect(serverLog).toHaveBeenCalledWith(
			'error',
			'auth',
			expect.stringContaining('Could not alert the admins of a security change (role-changed)')
		);
	});

	it('SH9: stopping all AI access tells them, and turning it off twice tells them once', async () => {
		const { database, by } = await setUp();
		stopAllAiAccess(database, by, LATER);
		const first = alertsOf(database).length;
		stopAllAiAccess(database, by, LATER);
		expect(alertsOf(database)).toHaveLength(first);
	});
});

describe('disabling and enabling a member', () => {
	it('SH9: tells nobody: it gives no one control of the server', async () => {
		const { database, by, pat } = await setUp();
		disableUser(database, by, pat.id, LATER);
		enableUser(database, by, pat.id, LATER);
		expect(alertsOf(database)).toEqual([]);
	});
});

describe('the alerts in the console', () => {
	it('SH9: each admin dismisses their own, up to the newest they saw', async () => {
		const { database, by, ada, kim } = await setUp();
		const tell = (at: number) => {
			alertAdmins(
				database,
				{ kind: 'provider-added', provider: `Provider ${at}` },
				{ kind: 'user', ...by },
				at
			);
		};
		tell(NOW);
		tell(NOW + 1);
		const [newest] = unseenAlerts(database, ada.id);
		expect(newest?.summary).toContain(String(NOW + 1));
		tell(NOW + 2);
		dismissAlerts(database, ada.id, newest?.atIso ?? '', LATER);
		expect(unseenAlerts(database, ada.id).map((alert) => alert.atIso)).toEqual([
			new Date(NOW + 2).toISOString()
		]);
		expect(unseenAlerts(database, kim.id)).toHaveLength(3);
	});

	it('SH9: the email links to Activity in this console', async () => {
		const { database, by, pat } = await setUp();
		database.delete(emailMessages).run();
		setRole(database, by, pat.id, 'admin', LATER);
		expect(JSON.stringify(emailsOf(database)[0])).toContain(`${CONSOLE_URL}/activity`);
	});
});

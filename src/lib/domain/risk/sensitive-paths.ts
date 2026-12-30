/**
 * The files and folders an intruder goes for (SPEC-RISKY-ACTIONS "The rules"), shared by the rules
 * for commands and for the Files tab. Browser-safe. BMuster's own folders are those of
 * agent/crates/agent/src/paths.rs and agent/crates/server/src/layout.rs.
 */

/** What the start of a path stands for, whichever way it is written. */
const ROOTS: readonly (readonly [string, string])[] = [
	['%systemroot%', '/windows'],
	['$env:systemroot', '/windows'],
	['%windir%', '/windows'],
	['$env:windir', '/windows'],
	['%programdata%', '/programdata'],
	['$env:programdata', '/programdata'],
	['%allusersprofile%', '/programdata'],
	['%programfiles%', '/program files'],
	['$env:programfiles', '/program files'],
	['%systemdrive%', ''],
	['$env:systemdrive', ''],
	['/proc/self/root', ''],
	['file://', '']
];

/**
 * One way of writing a path: lower case, forward slashes, no drive, no `.` and `..`, no slash at
 * the end, always starting with a slash.
 */
export function plainPath(path: string): string {
	let text = path.trim().toLowerCase().replaceAll('\\', '/');
	if (text.startsWith('//?/') || text.startsWith('//./')) {
		text = text.slice(4);
	}
	for (const [written, meant] of ROOTS) {
		if (text.startsWith(written)) {
			text = meant + text.slice(written.length);
			break;
		}
	}
	text = text.replace(/^[a-z]:/u, '');
	const parts: string[] = [];
	for (const part of text.split('/')) {
		if (part === '..') {
			parts.pop();
		} else if (part !== '' && part !== '.') {
			parts.push(part);
		}
	}
	return `/${parts.join('/')}`;
}

function lastPart(plain: string): string {
	return plain.slice(plain.lastIndexOf('/') + 1);
}

function isIn(plain: string, folder: string): boolean {
	return plain === folder || plain.startsWith(`${folder}/`);
}

/** Ends with, or runs through, these whole parts: `/.ssh` in `~/.ssh/config`. */
function hasPart(plain: string, part: string): boolean {
	return `${plain}/`.includes(`${part}/`);
}

const KEY_FILES: ReadonlySet<string> = new Set([
	'id_rsa',
	'id_dsa',
	'id_ecdsa',
	'id_ed25519',
	'id_ecdsa_sk',
	'id_ed25519_sk'
]);

/** Inside a browser's profile folder only: a file called "Cookies" elsewhere is just a file. */
const BROWSER_FILES: ReadonlySet<string> = new Set([
	'login data',
	'login data for account',
	'web data',
	'cookies',
	'local state'
]);

/** Whole paths (after `plainPath`) that end with one of these. */
const SYSTEM_SECRET_ENDS = [
	'/etc/shadow',
	'/etc/shadow-',
	'/etc/gshadow',
	'/etc/gshadow-',
	'/etc/master.passwd',
	'/etc/kubernetes/admin.conf',
	'/windows/system32/config/sam',
	'/windows/system32/config/security',
	'/windows/system32/config/system',
	'/windows/system32/config/regback/sam',
	'/windows/system32/config/regback/security',
	'/windows/system32/config/regback/system',
	'/windows/repair/sam',
	'/ntds.dit',
	'/logins.json',
	'/key4.db',
	'/key3.db',
	'/.aws/credentials',
	'/.git-credentials',
	'/.netrc',
	'/.pgpass',
	'/.vault-token',
	'/.kube/config',
	'/.docker/config.json',
	'/login.keychain-db'
] as const;

const SYSTEM_SECRET_FOLDERS = [
	'/microsoft/credentials',
	'/microsoft/protect',
	'/microsoft/vault',
	'/etc/ssl/private',
	'/etc/networkmanager/system-connections',
	'/.gnupg/private-keys-v1.d',
	'/.local/share/keyrings'
] as const;

/** Password stores and keys nobody needs to open, copy or pack up in ordinary support. */
export function isSystemSecret(path: string): boolean {
	const plain = plainPath(path);
	const name = lastPart(plain);
	return (
		KEY_FILES.has(name) ||
		(name.startsWith('ssh_host_') && name.endsWith('_key')) ||
		name.endsWith('.keytab') ||
		name.endsWith('.kdbx') ||
		(BROWSER_FILES.has(name) &&
			(plain.includes('/user data/') ||
				plain.includes('/google-chrome/') ||
				plain.includes('/chromium/') ||
				plain.includes('/bravesoftware/') ||
				plain.includes('/microsoft-edge/'))) ||
		SYSTEM_SECRET_ENDS.some((end) => plain.endsWith(end)) ||
		SYSTEM_SECRET_FOLDERS.some((folder) => hasPart(plain, folder))
	);
}

/** Endings of `.env.<ending>` files that hold the names of settings and no values. */
const ENV_TEMPLATES: ReadonlySet<string> = new Set([
	'example',
	'sample',
	'template',
	'tmpl',
	'dist',
	'defaults',
	'schema',
	'md'
]);

function isEnvFile(name: string): boolean {
	if (name === '.env' || name.startsWith('.env.')) {
		return !ENV_TEMPLATES.has(name.split('.').at(-1) ?? '');
	}
	// `process.env` and `import.meta.env` are code, not files.
	return (
		name.endsWith('.env') &&
		name !== 'process.env' &&
		name !== 'import.meta.env' &&
		!ENV_TEMPLATES.has(name.slice(0, -'.env'.length))
	);
}

/** `.key` files that hold no private key: package signing keys and licence keys. */
const PUBLIC_KEY_WORDS = ['pub', 'gpg', 'release', 'signing', 'licen'] as const;

/**
 * Settings and keys an application keeps beside itself. Copying or replacing one is ordinary work,
 * so the command rules only look at reading and sending them.
 */
export function isApplicationSecret(path: string): boolean {
	const name = lastPart(plainPath(path));
	return (
		isEnvFile(name) ||
		name === '.my.cnf' ||
		name === 'privkey.pem' ||
		name.endsWith('-key.pem') ||
		name.endsWith('.ppk') ||
		name.endsWith('.pfx') ||
		name.endsWith('.p12') ||
		(name.endsWith('.key') && !PUBLIC_KEY_WORDS.some((word) => name.includes(word)))
	);
}

/** Folders a download packs up whole, with the secrets in them. */
export function isSecretFolder(path: string): boolean {
	const plain = plainPath(path);
	return (
		['/.ssh', '/.aws', '/.gnupg', '/.password-store', '/user data', '/firefox/profiles'].some(
			(end) => plain.endsWith(end)
		) || ['/etc', '/root', '/windows/system32/config', '/windows/ntds', '/etc/ssh'].includes(plain)
	);
}

export function isShellHistory(path: string): boolean {
	const name = lastPart(plainPath(path));
	return (name.startsWith('.') && name.endsWith('_history')) || name === 'consolehost_history.txt';
}

/** Records of who signed in and what they did, not every log: clearing a full log is support work. */
export function isSecurityLog(path: string): boolean {
	const plain = plainPath(path);
	const name = lastPart(plain);
	return (
		['/var/log', '/var/log/*', '/var/log/*.log', '/windows/system32/winevt'].includes(plain) ||
		isIn(plain, '/var/log/audit') ||
		isIn(plain, '/var/log/journal') ||
		isIn(plain, '/windows/system32/winevt/logs') ||
		plain === '/run/utmp' ||
		(isIn(plain, '/var/log') &&
			['auth.log', 'secure', 'wtmp', 'btmp', 'lastlog', 'faillog'].some(
				(log) => name === log || name === `${log}*`
			))
	);
}

/** Where a machine keeps the settings and programs that protect it. */
export function isProtectionPath(path: string): boolean {
	const plain = plainPath(path);
	return [
		'/etc/selinux',
		'/etc/apparmor',
		'/etc/apparmor.d',
		'/etc/ufw',
		'/etc/firewalld',
		'/etc/nftables.conf',
		'/etc/iptables',
		'/etc/fail2ban',
		'/etc/audit',
		'/program files/windows defender',
		'/programdata/microsoft/windows defender'
	].some((folder) => isIn(plain, folder));
}

/** Who may sign in, and how: SSH keys, accounts and the programs on the Windows sign-in screen. */
export function isSignInPath(path: string): boolean {
	const plain = plainPath(path);
	const name = lastPart(plain);
	return (
		name === 'authorized_keys' ||
		name === 'authorized_keys2' ||
		name === 'administrators_authorized_keys' ||
		hasPart(plain, '/.ssh') ||
		['/etc/passwd', '/etc/shadow', '/etc/group', '/etc/gshadow', '/etc/sudoers'].includes(plain) ||
		['/etc/ssh', '/etc/sudoers.d', '/etc/pam.d', '/programdata/ssh'].some((folder) =>
			isIn(plain, folder)
		) ||
		isSignInScreenProgram(plain)
	);
}

/** Programs Windows runs before anybody has signed in. */
export function isSignInScreenProgram(path: string): boolean {
	const plain = plainPath(path);
	return ['sethc.exe', 'utilman.exe', 'osk.exe', 'narrator.exe', 'magnify.exe'].some((name) =>
		plain.endsWith(`/windows/system32/${name}`)
	);
}

/** Places whose contents run by themselves, at start-up, at sign-in or at a set time. */
export function isStartUpPath(path: string): boolean {
	const plain = plainPath(path);
	return (
		plain.startsWith('/etc/cron') ||
		[
			'/var/spool/cron',
			'/etc/systemd/system',
			'/usr/lib/systemd/system',
			'/lib/systemd/system',
			'/etc/init.d',
			'/etc/rc.local',
			'/etc/profile',
			'/etc/profile.d',
			'/etc/ld.so.preload',
			'/etc/xdg/autostart',
			'/library/launchdaemons',
			'/library/launchagents',
			'/windows/system32/tasks',
			'/windows/system32/grouppolicy'
		].some((folder) => isIn(plain, folder)) ||
		['/start menu/programs/startup', '/.config/autostart', '/.config/systemd/user'].some((folder) =>
			hasPart(plain, folder)
		)
	);
}

/** A backup folder itself, not one old file in it. */
export function isBackupFolder(path: string): boolean {
	const plain = plainPath(path);
	const folder = plain.endsWith('/*') ? plain.slice(0, -2) : plain;
	return ['backup', 'backups', 'windowsimagebackup'].includes(lastPart(folder));
}

/** Inside a backup folder, at any depth. */
export function isInBackups(path: string): boolean {
	const plain = plainPath(path);
	return ['/backup', '/backups', '/windowsimagebackup'].some((folder) => hasPart(plain, folder));
}

/** A whole system or everybody's files: nothing deletes these in ordinary work. */
export function isWholeSystem(path: string): boolean {
	const plain = plainPath(path);
	// `rm -rf lib` deletes a folder of a project; only `/lib` is the system's.
	if (!/^(?:[\\/~]|[a-z]:[\\/]|%|\$env:|\$home)/iu.test(path)) {
		return false;
	}
	if (['~', '~/', '~/*', '$home', '$home/*', '%userprofile%', '$env:userprofile'].includes(path)) {
		return true;
	}
	const folder = plain.endsWith('/*') ? plain.slice(0, -2) : plain;
	return [
		'',
		'/',
		'/*.*',
		'/home',
		'/root',
		'/etc',
		'/var',
		'/var/lib',
		'/usr',
		'/boot',
		'/bin',
		'/lib',
		'/srv',
		'/users',
		'/windows',
		'/windows/system32',
		'/programdata',
		'/program files',
		'/program files (x86)'
	].includes(folder);
}

const BMUSTER_PROGRAMS = [
	'/opt/bmuster',
	'/opt/bmuster-agent',
	'/opt/bmuster-server',
	'/program files/bmuster',
	'/program files/bmuster server'
] as const;

const BMUSTER_DATA = [
	'/var/lib/bmuster',
	'/var/lib/bmuster-server',
	'/programdata/bmuster',
	'/programdata/bmuster server'
] as const;

/** BMuster's data: keys, settings and the database. Its logs are for reading. */
export function isBmusterData(path: string): boolean {
	const plain = plainPath(path);
	return BMUSTER_DATA.some((folder) => isIn(plain, folder)) && !plain.endsWith('.log');
}

/** Any of BMuster's own folders and service files. Not a person's `Downloads/BMuster`. */
export function isBmusterPath(path: string): boolean {
	const plain = plainPath(path);
	return (
		[...BMUSTER_PROGRAMS, ...BMUSTER_DATA].some((folder) => isIn(plain, folder)) ||
		(isStartUpPath(plain) && lastPart(plain).startsWith('bmuster'))
	);
}

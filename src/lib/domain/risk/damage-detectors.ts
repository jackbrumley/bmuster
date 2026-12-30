/**
 * What an intruder does to a machine (SPEC-RISKY-ACTIONS "The rules"): reads its secrets, turns off
 * its protection, hides it, destroys data, and touches BMuster. Browser-safe.
 *
 * Each detector looks for the ordinary way of doing the thing, and leaves out what support does
 * every day: a false alarm that holds somebody's work costs more than a rare form that is missed.
 */
import { type ParsedCommand, programName, type Step } from './command-parse.ts';
import {
	anyStep,
	argText,
	type Detector,
	has,
	hasAny,
	isInlineCode,
	setsRegistry,
	valueOf
} from './detector.ts';
import {
	isApplicationSecret,
	isBackupFolder,
	isBmusterData,
	isBmusterPath,
	isSecurityLog,
	isShellHistory,
	isSystemSecret,
	isWholeSystem
} from './sensitive-paths.ts';
import {
	copiedFiles,
	deletedFiles,
	emptiedFiles,
	isRecursiveDeletion,
	readFiles,
	stoppedServices,
	writtenFiles
} from './step-actions.ts';

// --- Reads secrets

const CREDENTIAL_TOOLS: ReadonlySet<string> = new Set([
	...['mimikatz', 'lazagne', 'secretsdump.py', 'impacket-secretsdump', 'unshadow', 'pypykatz'],
	...['nanodump', 'mimipenguin', 'mimipenguin.sh']
]);

const REGISTRY_HIVES = /^(?:hklm|hkey_local_machine)\\(?:sam|security|system)$/u;

function readsHive(step: Step): boolean {
	return (
		step.program === 'reg' &&
		hasAny(step, ['save', 'export']) &&
		step.args.some((arg) => REGISTRY_HIVES.test(arg))
	);
}

function dumpsMemory(step: Step): boolean {
	const text = argText(step);
	return (
		(step.program.startsWith('procdump') && text.includes('lsass')) ||
		(step.program === 'rundll32' && text.includes('comsvcs')) ||
		(step.program === 'ntdsutil' && text.includes('ifm'))
	);
}

/** Looks for passwords in everybody's files, rather than in one file. */
function huntsPasswords(step: Step): boolean {
	const looksFor = step.args.some(
		(arg) => !arg.startsWith('/') && (arg.includes('password') || arg.includes('passwd'))
	);
	if (!looksFor) {
		return false;
	}
	if (step.program === 'findstr') {
		return step.args.some((arg) => /^\/[a-z]{0,4}s[a-z]{0,4}$/u.test(arg));
	}
	return (
		(step.program === 'grep' || step.program === 'rg') &&
		(step.program === 'rg' || step.args.some((arg) => /^-[a-z]{0,6}r[a-z]{0,6}$/u.test(arg))) &&
		step.args.some((arg) => isWholeSystem(arg))
	);
}

export const readsSecrets: Detector = (command) =>
	anyStep(
		(step) => CREDENTIAL_TOOLS.has(step.program),
		(step) => readFiles(step).some((file) => isSystemSecret(file) || isApplicationSecret(file)),
		(step) => copiedFiles(step).some(isSystemSecret),
		readsHive,
		dumpsMemory,
		huntsPasswords,
		(step) => step.program === 'getent' && has(step, 'shadow'),
		(step) => step.program === 'netsh' && has(step, 'wlan', 'key=clear'),
		(step) =>
			step.program === 'find' &&
			hasAny(step, ['-exec', '-execdir']) &&
			step.args.some(isSystemSecret),
		(step) => isInlineCode(step) && /\/etc\/g?shadow/u.test(argText(step))
	)(command) ||
	// `[IO.File]::ReadAllText('…')`: the path stands between the brackets, as a step of its own.
	(/\[(?:system\.)?io\.file\]::(?:read|open|copy)/u.test(command.text) &&
		command.steps.some((step) =>
			step.words.some((word) => isSystemSecret(word) || isApplicationSecret(word))
		));

// --- Turns off protection

/** The start of the service, process and package names of protection programs. */
const PROTECTION_SERVICES = [
	...['windefend', 'windows defender', 'microsoft defender', 'msmpeng', 'wdnissvc', 'wdfilter'],
	...['mpssvc', 'wscsvc', 'mssense', 'securityhealthservice', 'mdatp', 'csfalcon', 'csagent'],
	...['falcon-sensor', 'sentinel', 'sophos', 'savservice', 'mbamservice', 'ekrn', 'mcshield'],
	...['xagt', 'cylance', 'elastic-endpoint', 'elasticendpoint', 'elastic endpoint', 'wazuh'],
	...['huntress', 'threatlocker', 'ntrtscan', 'epsecurityservice', 'sepmasterservice'],
	...['cbdefense', 'cbagentd', 'carbonblack', 'osqueryd', 'clamav-daemon', 'clamd', 'firewalld'],
	...['ufw', 'nftables', 'iptables', 'apparmor', 'fail2ban']
] as const;

function isProtectionService(name: string): boolean {
	return name === 'sense' || PROTECTION_SERVICES.some((service) => name.startsWith(service));
}

const OFF_VALUES: ReadonlySet<string> = new Set(['false', '$false', '0', 'off', 'disabled', 'no']);

function weakensDefender(step: Step): boolean {
	if (step.program !== 'set-mppreference' && step.program !== 'add-mppreference') {
		return false;
	}
	return step.args.some((arg) => {
		if (arg.startsWith('-exclusion')) {
			return true;
		}
		if (!arg.startsWith('-disable')) {
			return false;
		}
		const value = valueOf(step, arg.split(':')[0] ?? arg);
		return value !== '' && !OFF_VALUES.has(value);
	});
}

/** Registry values that switch a protection off when they are 1, and when they are 0. */
const OFF_WHEN_SET = [
	...['disableantispyware', 'disableantivirus', 'disablerealtimemonitoring'],
	...['disablebehaviormonitoring', 'disableioavprotection']
] as const;
const OFF_WHEN_ZERO = ['enablelua', 'runasppl', 'enablefirewall', 'amsienable'] as const;

function weakensRegistry(step: Step): boolean {
	if (!setsRegistry(step)) {
		return false;
	}
	const value = step.program === 'reg' ? valueOf(step, '/d') : valueOf(step, '-value');
	const zero = /^(?:0x)?0+$/u.test(value);
	return (
		(!zero && hasAny(step, OFF_WHEN_SET)) || (zero && value !== '' && hasAny(step, OFF_WHEN_ZERO))
	);
}

function turnsOffFirewall(step: Step): boolean {
	switch (step.program) {
		case 'netsh':
			return (
				(has(step, 'advfirewall', 'state') && hasAny(step, ['off'])) ||
				(has(step, 'firewall', 'opmode') && hasAny(step, ['disable', 'mode=disable']))
			);
		case 'set-netfirewallprofile':
			return OFF_VALUES.has(valueOf(step, '-enabled'));
		case 'ufw':
			return hasAny(step, ['disable', 'reset']);
		case 'iptables':
		case 'ip6tables':
			return (
				(step.typedArgs.includes('-F') || step.args.includes('--flush')) &&
				!step.args.includes('-t')
			);
		case 'nft':
			return has(step, 'flush', 'ruleset');
		default:
			return false;
	}
}

function turnsOffLinuxGuard(step: Step): boolean {
	return (
		(step.program === 'setenforce' && hasAny(step, ['0', 'permissive'])) ||
		step.program === 'aa-teardown' ||
		step.program === 'aa-disable' ||
		(step.program === 'mdatp' && has(step, 'config') && argText(step).includes('disabled')) ||
		(['sed', 'echo', 'printf'].includes(step.program) &&
			/selinux=(?:disabled|permissive)/u.test(argText(step)))
	);
}

function removesProtection(step: Step): boolean {
	const text = argText(step);
	return (
		(['uninstall-windowsfeature', 'remove-windowsfeature'].includes(step.program) &&
			text.includes('windows-defender')) ||
		(step.program === 'disable-windowsoptionalfeature' && text.includes('windows-defender')) ||
		(step.program === 'wmic' &&
			text.includes('uninstall') &&
			PROTECTION_SERVICES.some((name) => text.includes(name))) ||
		(step.program === 'bcdedit' &&
			hasAny(step, ['testsigning', 'nointegritychecks']) &&
			hasAny(step, ['on', 'yes', 'true']))
	);
}

export const turnsOffProtection: Detector = (command) =>
	anyStep(
		(step) => stoppedServices(step).some(isProtectionService),
		weakensDefender,
		weakensRegistry,
		turnsOffFirewall,
		turnsOffLinuxGuard,
		removesProtection
	)(command) || command.text.includes('amsiutils');

// --- Hides tracks

const LOG_SERVICES: ReadonlySet<string> = new Set([
	...['eventlog', 'windows event log', 'auditd', 'rsyslog', 'rsyslogd', 'syslog-ng', 'syslog'],
	...['systemd-journald', 'sysmon', 'sysmon64']
]);

function clearsWindowsLogs(step: Step): boolean {
	const text = argText(step);
	switch (step.program) {
		case 'wevtutil':
			return hasAny(step, ['cl', 'clear-log']) || /(?:\/e|\/enabled):false/u.test(text);
		case 'clear-eventlog':
		case 'remove-eventlog':
		case 'clear-history':
			return true;
		case 'auditpol':
			return hasAny(step, ['/clear', '/remove']) || /\/(?:success|failure):disable/u.test(text);
		case 'fsutil':
			return has(step, 'usn', 'deletejournal');
		case 'set-psreadlineoption':
			return has(step, '-historysavestyle', 'savenothing');
		default:
			return false;
	}
}

function stopsHistory(step: Step): boolean {
	return (
		(step.program === 'history' && step.args.some((arg) => /^-[a-z]{0,3}c/u.test(arg))) ||
		(step.program === 'unset' && hasAny(step, ['histfile', 'histsize', 'histfilesize'])) ||
		(step.program === 'set' && has(step, '+o', 'history')) ||
		step.words.some((word) =>
			['histfile=/dev/null', 'histfile=', 'histsize=0', 'histfilesize=0'].includes(word)
		)
	);
}

function stopsAudit(step: Step): boolean {
	return (
		(step.program === 'auditctl' &&
			((has(step, '-e') && valueOf(step, '-e') === '0') || step.typedArgs.includes('-D'))) ||
		// Keeping a week is housekeeping; keeping a second is not.
		(step.program === 'journalctl' && /--vacuum-time[= ]\d{1,3}s(?: |$)/u.test(argText(step)))
	);
}

export const hidesTracks: Detector = (command) =>
	anyStep(
		clearsWindowsLogs,
		stopsHistory,
		stopsAudit,
		(step) => stoppedServices(step).some((name) => LOG_SERVICES.has(name)),
		(step) =>
			[...deletedFiles(step), ...emptiedFiles(step)].some(
				(file) => isShellHistory(file) || isSecurityLog(file)
			),
		(step) => step.program === 'remove-item' && command.text.includes('.historysavepath')
	)(command) ||
	command.text.includes('globalsession.clearlog') ||
	(command.text.includes('get-eventlog') && command.text.includes('.clear('));

// --- Destroys data or copies

const DISK = /^\/dev\/(?:sd[a-z]|vd[a-z]|xvd[a-z]|hd[a-z]|nvme\d|mmcblk\d|disk\d|mapper\/)/u;

function deletesCopies(step: Step): boolean {
	switch (step.program) {
		case 'vssadmin':
			return has(step, 'delete') && hasAny(step, ['shadows', 'shadowstorage']);
		case 'diskshadow':
			return has(step, 'delete');
		case 'wmic':
			return has(step, 'shadowcopy', 'delete');
		case 'wbadmin':
			return has(step, 'delete');
		case 'remove-wbbackupset':
		case 'remove-wbcatalog':
			return true;
		case 'bcdedit':
			return has(step, 'recoveryenabled', 'no') || hasAny(step, ['ignoreallfailures']);
		case 'borg':
			return has(step, 'delete');
		case 'zfs':
		case 'zpool':
			return has(step, 'destroy') && !step.args.some((arg) => arg.includes('@'));
		default:
			return false;
	}
}

/** `clean`, given to diskpart as a line of its own or through `echo`. */
function cleansDisk(step: Step, command: ParsedCommand): boolean {
	return (
		command.programs.has('diskpart') &&
		(step.program === 'clean' || (step.program === 'echo' && has(step, 'clean')))
	);
}

function wipesDisk(step: Step): boolean {
	const onDisk = step.args.some((arg) => DISK.test(arg));
	switch (step.program) {
		case 'format':
			return step.args.some((arg) => /^[a-z]:$/u.test(arg));
		case 'format-volume':
		case 'clear-disk':
		case 'remove-partition':
		case 'sdelete':
		case 'sdelete64':
		case 'blkdiscard':
			return true;
		case 'cipher':
			return step.args.some((arg) => arg.startsWith('/w'));
		case 'dd':
			return step.args.some((arg) => arg.startsWith('of=') && DISK.test(arg.slice(3)));
		case 'wipefs':
			return onDisk && step.args.some((arg) => arg === '--all' || /^-[a-z]{0,3}a/u.test(arg));
		case 'shred':
			return onDisk;
		case 'sgdisk':
			return step.typedArgs.includes('-Z') || has(step, '--zap-all');
		case 'parted':
			return hasAny(step, ['mklabel', 'mktable']);
		case 'cryptsetup':
			return has(step, 'luksformat');
		default:
			return (
				step.program === 'mkfs' ||
				step.program.startsWith('mkfs.') ||
				step.redirects.some(({ kind, target }) => kind === 'write' && DISK.test(target))
			);
	}
}

/** Encrypts files one after another and removes the originals. */
function encryptsFiles(command: ParsedCommand): boolean {
	const { steps } = command;
	const packed = steps.some(
		(step) =>
			['7z', '7za', 'rar'].includes(step.program) &&
			has(step, '-sdel') &&
			step.args.some((arg) => /^-(?:p|hp)./u.test(arg))
	);
	const many = steps.some((step) =>
		['for', 'foreach', 'find', 'foreach-object', 'get-childitem', 'gci', '%'].includes(step.program)
	);
	const encrypts = steps.some((step) => {
		const text = argText(step);
		return (
			(step.program === 'openssl' && has(step, 'enc') && !has(step, '-d')) ||
			(step.program === 'gpg' && hasAny(step, ['-c', '--symmetric'])) ||
			(step.program === 'find' && /-exec (?:openssl enc|gpg -c|gpg --symmetric)/u.test(text))
		);
	});
	const removes = steps.some(
		(step) =>
			['rm', 'shred', 'remove-item', 'del'].includes(step.program) ||
			(step.program === 'find' && hasAny(step, ['-delete', 'rm', 'shred']))
	);
	return packed || (many && encrypts && removes);
}

export const destroysData: Detector = (command) =>
	anyStep(
		deletesCopies,
		wipesDisk,
		cleansDisk,
		(step) => step.program === 'rm' && has(step, '--no-preserve-root'),
		(step) =>
			isRecursiveDeletion(step) &&
			deletedFiles(step).some((file) => isWholeSystem(file) || isBackupFolder(file)),
		(step) =>
			step.program === 'cipher' && has(step, '/e') && step.args.some((arg) => arg.startsWith('/s'))
	)(command) ||
	/win32_shadowcopy.{0,200}(?:delete|remove-)/u.test(command.text) ||
	/(?:delete|remove-).{0,60}win32_shadowcopy/u.test(command.text) ||
	encryptsFiles(command);

// --- Touches BMuster

const BMUSTER_PROGRAM = /^bmuster-?(?:agent|server)/u;

const BMUSTER_ACTIONS = [
	...['uninstall', 'rejoin', 'reset-password', 'reset-two-factor', 'resume-account'],
	...['local-network-mode', 'blocking']
] as const;

const DATABASE_READERS: ReadonlySet<string> = new Set(['sqlite3', 'sqlite']);

function isBmusterService(name: string): boolean {
	return name.startsWith('bmuster');
}

/** `bmuster-server reset-password`, also behind `docker exec`. */
function runsBmusterAction(step: Step): boolean {
	const program = step.words.findIndex((word) => BMUSTER_PROGRAM.test(programName(word)));
	return program !== -1 && BMUSTER_ACTIONS.some((action) => step.words.includes(action, program));
}

function stopsBmusterContainer(step: Step): boolean {
	return (
		(step.program === 'docker' || step.program === 'podman') &&
		['stop', 'kill', 'rm'].includes(step.args[0] ?? '') &&
		step.args.slice(1).some((arg) => arg.includes('bmuster'))
	);
}

export const touchesBmuster: Detector = anyStep(
	(step) => stoppedServices(step).some(isBmusterService),
	runsBmusterAction,
	stopsBmusterContainer,
	(step) => [...readFiles(step), ...copiedFiles(step)].some(isBmusterData),
	(step) => DATABASE_READERS.has(step.program) && step.args.some(isBmusterData),
	(step) =>
		[...deletedFiles(step), ...emptiedFiles(step), ...writtenFiles(step)].some(isBmusterPath)
);

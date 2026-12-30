/**
 * How an intruder keeps control of a machine (SPEC-RISKY-ACTIONS "The rules"): a way back in, hidden
 * content and a way out. Browser-safe. As in damage-detectors.ts, everyday work is left out first.
 */
import { isPowerShell, UNIX_SHELLS, type ParsedCommand, type Step } from './command-parse.ts';
import {
	anyStep,
	argText,
	type Detector,
	has,
	hasAny,
	isInlineCode,
	setsRegistry,
	SHELL_PROGRAM,
	valueOf
} from './detector.ts';
import { isSignInScreenProgram, isStartUpPath, plainPath } from './sensitive-paths.ts';
import {
	isSuspiciousPayload,
	runsUnseenContent,
	TEXT_RUNNERS,
	writtenFiles
} from './step-actions.ts';

// --- Makes a way back in

const ADMIN_GROUPS: ReadonlySet<string> = new Set([
	...['administrators', 'domain admins', 'enterprise admins', 'schema admins', 's-1-5-32-544'],
	...['sudo', 'wheel', 'root']
]);

/** The groups a Linux account gets: `usermod -aG sudo name`, `adduser name sudo`. */
function joinsAdminGroup(step: Step): boolean {
	const groups = step.args.flatMap((arg, index) => {
		if (/^(?:-[a-z]{0,3}g|--groups|--gid|--ingroup)$/u.test(arg)) {
			return [step.args[index + 1] ?? ''];
		}
		return arg.startsWith('--groups=') ? [arg.slice('--groups='.length)] : [];
	});
	if (step.program === 'adduser' && step.args[0]?.startsWith('-') === false) {
		groups.push(step.args[1] ?? '');
	}
	return groups.some((list) => list.split(',').some((name) => ADMIN_GROUPS.has(name)));
}

function addsAdministrator(step: Step): boolean {
	const toAdmins = step.args.some((arg) => arg.split(',').some((name) => ADMIN_GROUPS.has(name)));
	switch (step.program) {
		case 'net':
		case 'net1':
			return (
				(hasAny(step, ['localgroup', 'group']) && toAdmins && has(step, '/add')) ||
				(has(step, 'user') &&
					hasAny(step, ['administrator', 'guest']) &&
					hasAny(step, ['/active', '/active:yes']))
			);
		case 'add-localgroupmember':
		case 'add-adgroupmember':
		case 'add-adprincipalgroupmembership':
			return toAdmins;
		case 'enable-localuser':
			return hasAny(step, ['administrator', 'guest']);
		case 'useradd':
		case 'adduser':
		case 'usermod':
			// `-u 0`: a second root under another name.
			return joinsAdminGroup(step) || valueOf(step, '-u') === '0' || valueOf(step, '--uid') === '0';
		case 'gpasswd':
			return toAdmins && hasAny(step, ['-a', '--add']);
		default:
			return false;
	}
}

/** Files that decide who signs in, added to or replaced. */
function writesSignIn(step: Step): boolean {
	return writtenFiles(step).some((file) => {
		const plain = plainPath(file);
		return (
			/\/(?:administrators_)?authorized_keys2?$/u.test(plain) ||
			plain === '/etc/sudoers' ||
			plain.startsWith('/etc/sudoers.d/') ||
			plain === '/etc/passwd' ||
			plain === '/etc/shadow' ||
			plain === '/etc/ld.so.preload' ||
			isSignInScreenProgram(plain)
		);
	});
}

function schedules(step: Step): boolean {
	return (
		(step.program === 'schtasks' && hasAny(step, ['/create', '/change'])) ||
		(step.program === 'sc' && hasAny(step, ['create', 'config'])) ||
		['new-scheduledtaskaction', 'register-scheduledtask', 'new-service', 'crontab', 'at'].includes(
			step.program
		) ||
		(setsRegistry(step) && argText(step).includes('\\currentversion\\run')) ||
		writtenFiles(step).some(isStartUpPath)
	);
}

function hijacksSignInScreen(step: Step): boolean {
	const text = argText(step);
	return (
		setsRegistry(step) &&
		text.includes('image file execution options') &&
		hasAny(step, ['debugger'])
	);
}

function makesRootShell(step: Step): boolean {
	return (
		step.program === 'chmod' &&
		step.args.some((arg) => /^(?:u?\+s|[ug]{1,2}\+s|[4-7]\d{3})$/u.test(arg)) &&
		step.args.some((arg) => SHELL_PROGRAM.test(arg))
	);
}

export const makesWayBackIn: Detector = (command) =>
	anyStep(addsAdministrator, writesSignIn, hijacksSignInScreen, makesRootShell)(command) ||
	(command.steps.some(schedules) && isSuspiciousPayload(command.text)) ||
	(command.text.includes('commandlineeventconsumer') &&
		/(?:set-wmiinstance|new-ciminstance|register-)/u.test(command.text));

// --- Runs a download or hidden content

const RUNNERS: ReadonlySet<string> = new Set(TEXT_RUNNERS);

/** Everything after these belongs to a script or a command, not to PowerShell. */
const POWERSHELL_TAIL = /^[-/](?:f|file|c|command)$/u;

/** `-e`, `-enc`, `-EncodedCommand`: PowerShell takes any beginning of the name. */
function runsEncoded(step: Step): boolean {
	const tail = step.args.findIndex((arg) => POWERSHELL_TAIL.test(arg));
	const own = tail === -1 ? step.args : step.args.slice(0, tail);
	return (
		isPowerShell(step.program) &&
		own.some((arg) => {
			const name = arg.slice(1);
			return (
				/^[-/]/u.test(arg) && (name === 'ec' || (name !== '' && 'encodedcommand'.startsWith(name)))
			);
		})
	);
}

/** Windows programs that fetch or run something although that is not what they are for. */
function misusesWindowsTool(step: Step): boolean {
	const text = argText(step);
	switch (step.program) {
		case 'certutil':
			return /(?:^| )[-/]urlcache/u.test(text);
		case 'mshta':
			return /(?:https?:|javascript:|vbscript:)/u.test(text);
		case 'regsvr32':
			return text.includes('/i:http') || text.includes('scrobj');
		case 'rundll32':
			return text.includes('javascript:');
		case 'bitsadmin':
			return hasAny(step, ['/transfer', '/addfile']);
		default:
			return false;
	}
}

export const runsHiddenContent: Detector = (command) =>
	anyStep(
		// On Linux `iex` is Elixir's console.
		(step) =>
			RUNNERS.has(step.program) &&
			(command.family === 'windows' || /(?:pwsh|powershell)/u.test(command.text)),
		runsEncoded,
		misusesWindowsTool
	)(command) ||
	runsUnseenContent(command) ||
	(command.text.includes('[scriptblock]::create(') &&
		/(?:irm|iwr|invoke-|downloadstring|frombase64string)/u.test(command.text)) ||
	/reflection\.assembly\]::load\(.{0,200}(?:frombase64string|downloaddata)/u.test(command.text);

// --- Opens a way out

const TUNNELS: ReadonlySet<string> = new Set([
	...['ngrok', 'frpc', 'frps', 'chisel', 'localtunnel', 'bore', 'rathole', 'pagekite', 'gost'],
	...['wstunnel', 'revsocks', 'ligolo-agent', 'ligolo-ng', 'dnscat', 'dnscat2', 'iodine'],
	...['powercat', 'devtunnel']
]);

function opensTunnel(step: Step): boolean {
	switch (step.program) {
		case 'cloudflared':
			return hasAny(step, ['tunnel', 'access']) || has(step, 'service', 'install');
		case 'lt':
			return hasAny(step, ['--port', '-p']);
		case 'tailscale':
			return has(step, 'funnel');
		case 'code':
			return step.args[0] === 'tunnel';
		case 'ssh':
		case 'autossh':
		case 'plink':
			// Capitals only: -R and -D open a way back through this machine, -l names a user.
			return step.typedArgs.some((arg, index) => {
				const option = /^-[a-zA-Z]{0,6}[RD]/u.exec(arg)?.[0];
				if (option === undefined) {
					return false;
				}
				// `ssh host ls -R /srv` lists a folder; a forward starts with a port or an address.
				const forward =
					arg.length > option.length ? arg.slice(option.length) : step.args[index + 1];
				return /^(?:\d|\*|[\w.-]{1,64}:\d)/u.test(forward ?? '');
			});
		case 'netsh':
			return has(step, 'portproxy', 'add');
		default:
			return TUNNELS.has(step.program) && !hasAny(step, ['--version', 'version', '--help']);
	}
}

const NETCATS: ReadonlySet<string> = new Set(['nc', 'ncat', 'netcat', 'nc.traditional', 'nc64']);

function handsOverShell(step: Step, command: ParsedCommand): boolean {
	const text = argText(step);
	if (NETCATS.has(step.program)) {
		return (
			step.args.some((arg) => /^-[a-z]{0,5}e$/u.test(arg)) ||
			hasAny(step, ['--exec', '--sh-exec']) ||
			(has(step, '-c') && step.args.some((arg) => SHELL_PROGRAM.test(arg))) ||
			(command.programs.has('mkfifo') &&
				[...UNIX_SHELLS].some((name) => command.programs.has(name)))
		);
	}
	if (step.program === 'socat') {
		return /(?:exec|system):/u.test(text);
	}
	return (
		isInlineCode(step) &&
		(text.includes('socket') || text.includes('fsockopen')) &&
		/(?:dup2|pty\.spawn|open\(stdin|exec\()/u.test(text)
	);
}

export const opensWayOut: Detector = (command) =>
	anyStep(opensTunnel, handsOverShell)(command) ||
	// Testing whether a port answers uses /dev/tcp too, without a shell on it.
	(/\/dev\/(?:tcp|udp)\//u.test(command.text) && /(?:sh -i|0>&1|0<&1|<&1 )/u.test(command.text)) ||
	(command.text.includes('sockets.tcpclient') &&
		command.text.includes('getstream(') &&
		/(?:iex|invoke-expression|cmd\.exe)/u.test(command.text));

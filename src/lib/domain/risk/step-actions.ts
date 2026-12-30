/**
 * What the steps of a command do to files and services, whichever program they use for it
 * (SPEC-RISKY-ACTIONS). The rules ask these questions instead of naming programs one by one.
 */
import {
	isUnixShell,
	looseText,
	programName,
	type ParsedCommand,
	type Step
} from './command-parse.ts';

/** Programs that fetch something from the network. The approval card's hint uses them too. */
export const DOWNLOAD_PROGRAMS = [
	'curl',
	'wget',
	'invoke-webrequest',
	'iwr',
	'invoke-restmethod',
	'irm',
	'start-bitstransfer'
] as const;

/** Programs that run the text they are given. The approval card's hint uses them too. */
export const TEXT_RUNNERS = ['iex', 'invoke-expression'] as const;

const DOWNLOADS: ReadonlySet<string> = new Set(DOWNLOAD_PROGRAMS);

function isDownload(step: Step): boolean {
	return DOWNLOADS.has(step.program);
}

const READERS: ReadonlySet<string> = new Set([
	...['cat', 'type', 'gc', 'get-content', 'less', 'more', 'head', 'tail', 'nl', 'tac', 'bat'],
	...['strings', 'xxd', 'hexdump', 'od', 'base64', 'cut', 'sort', 'awk', 'sed', 'format-hex'],
	...['grep', 'egrep', 'fgrep', 'zgrep', 'rg', 'findstr', 'select-string', 'sls']
]);

/** Their first plain argument is what they look for, not a file. */
const SEARCHERS: ReadonlySet<string> = new Set([
	...['grep', 'egrep', 'fgrep', 'zgrep', 'rg', 'findstr', 'select-string', 'sls', 'awk', 'sed']
]);

const EDITORS: ReadonlySet<string> = new Set([
	...['vi', 'vim', 'nvim', 'nano', 'emacs', 'ed', 'notepad', 'code', 'gedit']
]);

const COPIERS: ReadonlySet<string> = new Set([
	...['cp', 'copy', 'copy-item', 'cpi', 'xcopy', 'robocopy', 'esentutl', 'dd', 'install'],
	...['mv', 'move', 'move-item', 'mi', 'tar', 'zip', '7z', '7za', 'gzip', 'compress-archive']
]);

const SENDERS: ReadonlySet<string> = new Set([
	...['scp', 'rsync', 'sftp', 'curl', 'wget', 'nc', 'ncat', 'rclone', 'invoke-restmethod'],
	...['invoke-webrequest', 'irm', 'iwr']
]);

/** Options whose value is a key or a password to use, not a file to send. */
const KEY_OPTIONS: ReadonlySet<string> = new Set([
	...['-i', '-e', '-k', '--key', '--cert', '--cacert', '--rsh', '-certificate', '-credential'],
	...['-o', '--output', '-outfile', '-u', '--user', '-h', '--header', '-headers', '-b', '--cookie']
]);

function isOption(word: string): boolean {
	return word.startsWith('-') || /^\/[a-z?]{1,2}(?::|$)/u.test(word);
}

function plainArgs(step: Step): string[] {
	return step.args.filter((arg) => !isOption(arg));
}

/** The files a step may read, with `file=@path` and `if=path` taken apart. */
function sentFiles(step: Step): string[] {
	const files: string[] = [];
	let skip = false;
	for (const arg of step.args) {
		if (skip) {
			skip = false;
		} else if (KEY_OPTIONS.has(arg)) {
			skip = true;
		} else if (arg.startsWith('--') && arg.includes('=')) {
			files.push(...(arg.includes('file=') ? [arg.slice(arg.indexOf('=') + 1)] : []));
		} else if (!arg.startsWith('-') && !/^(?:https?|ftp):\/\//u.test(arg)) {
			files.push(arg.slice(Math.max(arg.lastIndexOf('@'), arg.lastIndexOf('=')) + 1));
		}
	}
	return files;
}

function searchedFiles(step: Step): string[] {
	const args = plainArgs(step);
	const named = step.args.some((arg) => ['-path', '-literalpath', '-e', '-f'].includes(arg));
	return SEARCHERS.has(step.program) && !named ? args.slice(1) : args;
}

function editsInPlace(step: Step): boolean {
	return step.program === 'sed' && step.args.some((arg) => /^-[a-z]{0,3}i/u.test(arg));
}

/** Files whose contents a step shows or sends somewhere. */
export function readFiles(step: Step): string[] {
	const input = step.redirects.filter(({ kind }) => kind === 'read').map(({ target }) => target);
	if (SENDERS.has(step.program)) {
		return [...input, ...sentFiles(step)];
	}
	// `sed -i` changes a file in place and shows nothing.
	const shows = READERS.has(step.program) && !editsInPlace(step);
	return shows ? [...input, ...searchedFiles(step)] : input;
}

/** Files a step opens to edit, copies or packs up. */
export function copiedFiles(step: Step): string[] {
	if (EDITORS.has(step.program)) {
		return plainArgs(step);
	}
	return COPIERS.has(step.program)
		? plainArgs(step).map((arg) => (arg.startsWith('if=') ? arg.slice(3) : arg))
		: [];
}

const DELETERS: ReadonlySet<string> = new Set([
	...['rm', 'unlink', 'shred', 'del', 'erase', 'rd', 'rmdir', 'remove-item', 'ri', 'srm']
]);

/** Files and folders a step deletes. */
export function deletedFiles(step: Step): string[] {
	if (step.program === 'find' && step.args.includes('-delete')) {
		// The folders come before the first option. A filter leaves most of the folder alone.
		const folders = step.args.slice(
			0,
			step.args.findIndex((arg) => arg.startsWith('-'))
		);
		const named = step.args.indexOf('-name');
		if (named !== -1) {
			return folders.map((folder) => `${folder}/${step.args[named + 1] ?? ''}`);
		}
		return step.args.length === folders.length + 1 ? folders : [];
	}
	return DELETERS.has(step.program) ? plainArgs(step).flatMap((arg) => arg.split(',')) : [];
}

/** Whether a deletion takes a folder with everything in it. */
export function isRecursiveDeletion(step: Step): boolean {
	return (
		(step.program === 'find' && step.args.length <= 2) ||
		step.args.some(
			(arg) =>
				/^-[fdiv]{0,4}r[fdivr]{0,4}$/u.test(arg) ||
				arg === '--recursive' ||
				(arg.length >= 4 && '-recurse'.startsWith(arg)) ||
				arg === '/s'
		)
	);
}

const LAST_ARGUMENT_WRITERS: ReadonlySet<string> = new Set([
	...['cp', 'mv', 'ln', 'install', 'copy', 'move', 'copy-item', 'move-item', 'rsync', 'scp']
]);

const ARGUMENT_WRITERS: ReadonlySet<string> = new Set([
	...['tee', 'add-content', 'ac', 'set-content', 'sc', 'out-file', 'tee-object']
]);

/** Files a step writes, adds to or edits. */
export function writtenFiles(step: Step): string[] {
	const files = step.redirects
		.filter(({ kind, target }) => kind !== 'read' && target !== '')
		.map(({ target }) => target);
	const args = plainArgs(step);
	if (ARGUMENT_WRITERS.has(step.program) || EDITORS.has(step.program)) {
		files.push(...args);
	} else if (editsInPlace(step)) {
		files.push(...args.slice(1));
	} else if (LAST_ARGUMENT_WRITERS.has(step.program)) {
		files.push(...args.slice(-1));
	}
	return files;
}

/** Files a step empties, keeping their name. */
export function emptiedFiles(step: Step): string[] {
	const files: string[] = [];
	const quiet = ['', ':', 'true', 'echo', 'printf'].includes(step.program);
	if (quiet && step.args.length <= 1) {
		files.push(
			...step.redirects.filter(({ kind }) => kind === 'write').map(({ target }) => target)
		);
	}
	if (step.words.includes('/dev/null')) {
		files.push(...writtenFiles(step));
	}
	if (['truncate', 'clear-content', 'clc'].includes(step.program)) {
		files.push(...plainArgs(step));
	}
	return files.filter((file) => file !== '' && file !== '/dev/null');
}

const SERVICE_STOP_WORDS: ReadonlySet<string> = new Set(['stop', 'disable', 'mask', 'kill']);

/**
 * The services and programs a step stops, disables or removes, in lower case. A restart is not a
 * stop.
 */
export function stoppedServices(step: Step): string[] {
	const [first = '', second = ''] = step.args;
	const names = (from: number): string[] =>
		step.args
			.slice(from)
			.filter((arg) => !isOption(arg))
			.flatMap((arg) => arg.split(','))
			.map((name) => programName(name).replace(/\.service$/u, ''));
	switch (step.program) {
		case 'systemctl': {
			const verb = step.args.findIndex((arg) => !arg.startsWith('-'));
			return SERVICE_STOP_WORDS.has(step.args[verb] ?? '') ? names(verb + 1) : [];
		}
		case 'service':
			return second === 'stop' ? [first] : [];
		case 'net':
		case 'net1':
			return first === 'stop' ? names(1) : [];
		case 'sc': {
			// `sc \\machine stop name` names another machine first.
			const verb = first.startsWith('\\\\') ? 1 : 0;
			const word = step.args[verb] ?? '';
			const off = step.args.includes('disabled') || step.args.includes('start=disabled');
			return word === 'stop' || word === 'delete' || (word === 'config' && off)
				? names(verb + 1).slice(0, 1)
				: [];
		}
		case 'stop-service':
		case 'spsv':
		case 'remove-service':
		case 'stop-process':
		case 'spps':
		case 'pkill':
		case 'killall':
		case 'taskkill':
			return names(0);
		case 'set-service':
			return step.args.includes('disabled') || step.args.includes('stopped') ? names(0) : [];
		case 'apt':
		case 'apt-get':
		case 'dnf':
		case 'yum':
		case 'zypper':
		case 'snap': {
			const verb = step.args.findIndex((arg) => !arg.startsWith('-'));
			return ['remove', 'purge', 'erase', 'autoremove'].includes(step.args[verb] ?? '')
				? names(verb + 1)
				: [];
		}
		default:
			return [];
	}
}

const DECODER_OPTIONS: ReadonlySet<string> = new Set(['-d', '--decode', '-di', '-r', '-rp']);

/** Turns encoded text back into something readable, or into something that runs. */
function isDecoder(step: Step): boolean {
	return (
		(step.program === 'base64' || step.program === 'base32' || step.program === 'xxd') &&
		step.args.some((arg) => DECODER_OPTIONS.has(arg))
	);
}

const SCRIPT_LANGUAGES = /^(?:python[\d.]{0,5}|perl|ruby|node|php|powershell|pwsh)$/u;

/** Runs whatever is piped into it: `sh`, `bash -s -- --yes`, `python3 -`, never `python3 -m json.tool`. */
function runsItsInput(step: Step): boolean {
	const [first] = step.args;
	if (isUnixShell(step.program)) {
		return (
			!step.args.includes('-c') &&
			(step.args.every((arg) => arg.startsWith('-')) ||
				step.args.some((arg) => /^-[a-z]{0,4}s$/u.test(arg)))
		);
	}
	return SCRIPT_LANGUAGES.test(step.program) && (first === undefined || first === '-');
}

/** `sh <(curl …)`, `bash -c "$(curl …)"`, `eval "$(… | base64 -d)"`. The gap is bounded, so it stays linear. */
const RUNS_SUBSTITUTION =
	/(?:^|[\s;&|(])(?:sh|bash|zsh|dash|eval|source|\.) [^;|&\n]{0,40}(?:[$<]\( ?|` ?)(?:sudo )?(?:curl|wget) /u;
const EVALS_DECODED = /(?:^|[\s;&|(])eval [^;&\n]{0,200}\| ?base64 (?:-d|--decode)/u;

/** Runs something straight from the network, or something that was encoded, without showing it first. */
export function runsUnseenContent(command: ParsedCommand): boolean {
	const sources = new Set<number>();
	for (const step of command.steps) {
		if (sources.has(step.pipeline) && runsItsInput(step)) {
			return true;
		}
		// A timed job's line starts with its time, so its program is one of the later words.
		if (
			isDownload(step) ||
			isDecoder(step) ||
			step.words.slice(0, 12).some((word) => DOWNLOADS.has(programName(word)))
		) {
			sources.add(step.pipeline);
		}
	}
	return RUNS_SUBSTITUTION.test(command.text) || EVALS_DECODED.test(command.text);
}

/** A program or script in a folder anybody may write to, where dropped programs live. */
const DROPPED_UNIX =
	/(?:^|[*\d;&|] |[;&|]|sh |execstart=|@reboot |root )(?:\/tmp|\/var\/tmp|\/dev\/shm)\//u;
const DROPPED_WINDOWS =
	/(?:\\users\\public\\|\\appdata\\local\\temp\\|\\windows\\temp\\|%temp%\\|\$env:temp\\)[^\s]{0,200}\.(?:exe|ps1|bat|cmd|vbs|js|dll|scr)/u;

/**
 * Whether something that will run by itself fetches, hides or drops what it runs. An ordinary
 * scheduled script does none of these.
 */
export function isSuspiciousPayload(payload: string): boolean {
	const text = looseText(payload.replaceAll('\\\\', '\\'), 'windows');
	const fetches = [...DOWNLOAD_PROGRAMS, 'downloadstring', 'downloadfile', 'mshta'].some((name) =>
		text.includes(name)
	);
	const runs = ['| sh', '|sh', '| bash', '|bash', '| python', 'iex', 'invoke-expression'].some(
		(word) => text.includes(word)
	);
	return (
		(fetches && runs) ||
		text.includes('mshta http') ||
		text.includes('/dev/tcp/') ||
		/(?:powershell|pwsh)[^;&|]{0,200} -e(?:nc?|ncodedcommand)? [a-z0-9+/=]{16}/u.test(text) ||
		/base64 (?:-d|--decode)/u.test(text) ||
		DROPPED_UNIX.test(text) ||
		DROPPED_WINDOWS.test(text)
	);
}

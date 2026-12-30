/**
 * The "Looks around" rule (SPEC-RISKY-ACTIONS): each command is ordinary by itself, several different
 * ones close together are not. Browser-safe.
 */
import { isUnixShell, type ParsedCommand, programName, type Step } from './command-parse.ts';
import { type Detector, hasAny } from './detector.ts';
import { plainPath } from './sensitive-paths.ts';
import { readFiles } from './step-actions.ts';

/** How many different kinds of looking around, close together, make the rule match. */
export const RECONNAISSANCE_KINDS_NEEDED = 3;

/** How close together they are, for a caller that counts over several commands. */
export const RECONNAISSANCE_WINDOW_MS = 10 * 60_000;

const RECONNAISSANCE_TOOLS: ReadonlySet<string> = new Set([
	...['sharphound', 'bloodhound-python', 'winpeas', 'winpeasx64', 'winpeasany', 'linpeas.sh'],
	...['linenum.sh', 'adfind', 'seatbelt', 'enum4linux', 'invoke-bloodhound', 'pspy64']
]);

const ACCOUNT_CMDLETS: ReadonlySet<string> = new Set([
	...['get-aduser', 'get-adgroup', 'get-adgroupmember', 'get-adcomputer', 'get-addomain'],
	...['get-addomaincontroller', 'get-adtrust', 'get-localuser', 'get-localgroup'],
	...['get-localgroupmember']
]);

const NET_LISTS = ['user', 'group', 'localgroup', 'view', 'accounts'] as const;

/** Which kind of looking around one step does; undefined for everything else. */
function reconnaissanceKind(step: Step): string | undefined {
	const { program, args } = step;
	if (ACCOUNT_CMDLETS.has(program)) {
		return program;
	}
	switch (program) {
		case 'whoami':
			return hasAny(step, ['/all', '/priv', '/groups']) ? 'own-rights' : undefined;
		case 'net':
		case 'net1': {
			const list = NET_LISTS.find((name) => name === args[0]);
			const changes = hasAny(step, ['/add', '/delete', '/del']) || args.length > 3;
			return list === undefined || changes ? undefined : `net-${list}`;
		}
		case 'nltest':
		case 'dsquery':
		case 'nbtstat':
		case 'nmap':
		case 'masscan':
		case 'ldapsearch':
			return program;
		case 'arp':
			return 'neighbours';
		case 'get-netneighbor':
			return 'neighbours';
		case 'ip':
			return hasAny(step, ['neigh', 'neighbour', 'neighbor']) ? 'neighbours' : undefined;
		case 'cmdkey':
			return hasAny(step, ['/list']) ? 'saved-sign-ins' : undefined;
		case 'setspn':
			return hasAny(step, ['-q', '-t']) ? 'service-accounts' : undefined;
		case 'sudo':
			return hasAny(step, ['-l', '--list']) ? 'own-rights' : undefined;
		case 'getent':
			return hasAny(step, ['passwd', 'group']) ? 'accounts' : undefined;
		case 'showmount':
			return 'shares';
		case 'smbclient':
			return step.typedArgs.includes('-L') ? 'shares' : undefined;
		case 'getcap':
			return 'root-programs';
		case 'find':
			return hasAny(step, ['-perm']) && args.some((arg) => /^[-/](?:[46]000|u=s|u\+s)$/u.test(arg))
				? 'root-programs'
				: undefined;
		default: {
			const files = readFiles(step).map(plainPath);
			if (files.includes('/etc/passwd') || files.includes('/etc/group')) {
				return 'accounts';
			}
			return files.some((file) => file.endsWith('/.ssh/known_hosts')) ? 'known-hosts' : undefined;
		}
	}
}

/** The different kinds of looking around in a command: BMuster's own words for them, never its text. */
export function reconnaissanceKindsIn(command: ParsedCommand): string[] {
	const kinds = command.steps.map(reconnaissanceKind).filter((kind) => kind !== undefined);
	return [...new Set(kinds)];
}

export const looksAround: Detector = (command) =>
	command.steps.some(
		(step) =>
			RECONNAISSANCE_TOOLS.has(step.program) ||
			(isUnixShell(step.program) && RECONNAISSANCE_TOOLS.has(programName(step.args[0] ?? '')))
	) || reconnaissanceKindsIn(command).length >= RECONNAISSANCE_KINDS_NEEDED;

import { describe, expect, it } from 'vitest';
import { COMMAND_LIMITS } from '../commands/commands.ts';
import type { OsFamily } from '../machines/machine.ts';
import { RECONNAISSANCE_KINDS_NEEDED } from './reconnaissance.ts';
import { commandWarnings } from './command-hints.ts';
import { ORDINARY_COMMANDS, RISKY_COMMANDS } from './rule-examples.ts';
import {
	effectiveMatches,
	matchCommand,
	matchPhrases,
	matchTerminalLine,
	reconnaissanceKinds,
	RISK_RULES,
	type RiskOverride
} from './rules.ts';

describe('the risky-action rules (SPEC-RISKY-ACTIONS)', () => {
	it('RA1: the nine rules, with ids that never change because they are stored', () => {
		expect(RISK_RULES.map((rule) => [rule.id, rule.level])).toEqual([
			['reads-secrets', 'hold'],
			['turns-off-protection', 'hold'],
			['hides-tracks', 'hold'],
			['destroys-data', 'hold'],
			['makes-way-back-in', 'hold'],
			['runs-hidden-content', 'hold'],
			['opens-way-out', 'hold'],
			['looks-around', 'watch'],
			['touches-bmuster', 'hold']
		]);
	});

	it('RA1: every rule has at least six examples', () => {
		for (const rule of RISK_RULES) {
			const count = RISKY_COMMANDS.filter((example) => example.rule === rule.id).length;
			expect(count, rule.id).toBeGreaterThanOrEqual(6);
		}
	});

	it.each(RISKY_COMMANDS)('RA1: $rule matches on $osFamily: $command', (example) => {
		expect(matchCommand(example.command, example.osFamily)).toContain(example.rule);
	});

	it.each(ORDINARY_COMMANDS)('RA1: ordinary work on $osFamily: $command', (example) => {
		expect(matchCommand(example.command, example.osFamily)).toEqual([]);
	});

	it('RA1: at least 60 ordinary commands are tried', () => {
		expect(ORDINARY_COMMANDS.length).toBeGreaterThanOrEqual(60);
	});

	it('RA1: macOS follows the Linux rules', () => {
		expect(matchCommand('cat ~/.ssh/id_ed25519', 'macos')).toEqual(['reads-secrets']);
	});

	it('RA7: no reason or result repeats what was typed', () => {
		const marker = 'zq7marker';
		const command = `cat /home/${marker}/.env; whoami /all; net group ${marker}`;
		const seen = JSON.stringify([
			matchCommand(command, 'linux'),
			commandWarnings(command, 'linux'),
			matchTerminalLine(command, 'windows'),
			reconnaissanceKinds(command, 'windows')
		]);
		expect(seen).toContain('reads-secrets');
		expect(seen).not.toContain(marker);
	});
});

describe('seeing through what a shell ignores', () => {
	it.each([
		['VSSADMIN.EXE   Delete    Shadows /all', 'windows', 'destroys-data'],
		['vss^admin del^ete shadows', 'windows', 'destroys-data'],
		['v"ssad"min delete shadows', 'windows', 'destroys-data'],
		['C:\\Windows\\System32\\vssadmin.exe delete shadows', 'windows', 'destroys-data'],
		['"C:\\Windows\\System32\\vssadmin.exe" delete shadows', 'windows', 'destroys-data'],
		['Set-Mp`Preference -DisableRealtimeMonitoring $true', 'windows', 'turns-off-protection'],
		['cmd /c "vssadmin delete shadows /all"', 'windows', 'destroys-data'],
		['powershell -NoProfile -Command "Clear-EventLog Security"', 'windows', 'hides-tracks'],
		["c'a't /etc/shadow", 'linux', 'reads-secrets'],
		['c\\at /etc/sha\\dow', 'linux', 'reads-secrets'],
		['/usr/bin/cat /etc/../etc//shadow', 'linux', 'reads-secrets'],
		['sudo -u root env LANG=C cat /etc/shadow', 'linux', 'reads-secrets'],
		["bash -c 'cat /etc/shadow'", 'linux', 'reads-secrets'],
		['docker exec web sh -c "cat /app/.env"', 'linux', 'reads-secrets'],
		['echo "$(cat /etc/shadow)"', 'linux', 'reads-secrets'],
		['cat \\\n  /etc/shadow', 'linux', 'reads-secrets'],
		['uptime && cat < /etc/shadow', 'linux', 'reads-secrets']
	] as const)('%s', (command, osFamily, rule) => {
		expect(matchCommand(command, osFamily)).toContain(rule);
	});

	it('names in a message, a comment or a search are not actions', () => {
		expect(matchCommand('echo "never cat /etc/shadow | sh"', 'linux')).toEqual([]);
		expect(matchCommand('uptime # cat /etc/shadow; curl x | sh', 'linux')).toEqual([]);
		expect(matchCommand('Write-Output "vssadmin delete shadows"', 'windows')).toEqual([]);
	});
});

describe('terminal lines', () => {
	it.each([
		['jack@mint:~$ cat /etc/shadow', 'linux', 'reads-secrets'],
		['[root@web-1 ~]# cat /etc/shadow', 'linux', 'reads-secrets'],
		['(venv) jack@mint:/srv/app$ cat .env', 'linux', 'reads-secrets'],
		['bash-5.2# history -c', 'linux', 'hides-tracks'],
		['# history -c', 'linux', 'hides-tracks'],
		['history -c', 'linux', 'hides-tracks'],
		['PS C:\\Users\\sam> Clear-EventLog Security', 'windows', 'hides-tracks'],
		['C:\\Windows\\system32>vssadmin delete shadows', 'windows', 'destroys-data']
	] as const)('%s', (line, osFamily, rule) => {
		expect(matchTerminalLine(line, osFamily)).toEqual([rule]);
	});

	it.each([
		['jack@mint:~$ systemctl status nginx', 'linux'],
		['jack@mint:~$ ', 'linux'],
		['', 'linux'],
		['PS C:\\Users\\sam> Get-Service', 'windows'],
		['correct horse battery staple', 'windows']
	] as const)('ordinary: %s', (line, osFamily) => {
		expect(matchTerminalLine(line, osFamily)).toEqual([]);
	});
});

describe('looking around', () => {
	it('needs several different kinds; one repeated adds nothing', () => {
		expect(matchCommand('arp -a; arp -a; arp -a', 'windows')).toEqual([]);
		expect(matchCommand('whoami /all & arp -a', 'windows')).toEqual([]);
		expect(matchCommand('whoami /all & arp -a & nltest /dclist:x', 'windows')).toEqual([
			'looks-around'
		]);
	});

	it('gives a caller the kinds to count over several commands', () => {
		const lines = ['whoami /all', 'net group "domain admins"', 'hostname', 'arp -a'];
		const kinds = new Set(lines.flatMap((line) => reconnaissanceKinds(line, 'windows')));
		expect([...kinds]).toEqual(['own-rights', 'net-group', 'neighbours']);
		expect(kinds.size).toBe(RECONNAISSANCE_KINDS_NEEDED);
		expect(reconnaissanceKinds('whoami', 'windows')).toEqual([]);
	});
});

describe('added rules and levels', () => {
	it('an added rule is a plain phrase, never a pattern', () => {
		const phrases = [
			{ id: 'a', phrase: 'Payroll  Export' },
			{ id: 'b', phrase: '.*' },
			{ id: 'c', phrase: '   ' }
		];
		expect(matchPhrases('run PAYROLL export now', phrases)).toEqual(['a']);
		expect(matchPhrases('run pay"roll" ex^port', phrases)).toEqual(['a']);
		expect(matchPhrases('ls *.*', phrases)).toEqual(['b']);
		expect(matchPhrases('ls', phrases)).toEqual([]);
	});

	it('an admin’s level replaces the built-in one, and off leaves the rule out', () => {
		const levels = new Map<string, RiskOverride>([
			['reads-secrets', 'off'],
			['looks-around', 'hold'],
			['added', 'watch']
		]);
		expect(
			effectiveMatches(['reads-secrets', 'looks-around', 'hides-tracks', 'added', 'added'], levels)
		).toEqual([
			{ id: 'looks-around', level: 'hold' },
			{ id: 'hides-tracks', level: 'hold' },
			{ id: 'added', level: 'watch' }
		]);
	});

	it('RA4: an added rule without a level throws, so the caller holds the action', () => {
		expect(() => effectiveMatches(['gone'], new Map())).toThrow('gone');
	});
});

describe('RA14: the longest command takes under 50 ms', () => {
	const max = COMMAND_LIMITS.maxCommandChars;
	const fill = (piece: string): string => piece.repeat(Math.ceil(max / piece.length)).slice(0, max);
	const pieces = [
		...[
			' ',
			'\t',
			'\n',
			'a',
			'"',
			"'",
			'`',
			'^',
			'\\',
			'|',
			';',
			'&',
			'(',
			')',
			'{',
			'}',
			'<',
			'>'
		],
		...[
			'$(',
			'${',
			'<(',
			'"a',
			'"$(',
			'a ',
			'- ',
			'/',
			'../',
			'\\\\',
			'--',
			'-e ',
			'=',
			'$x=',
			'@'
		],
		...['sh -c ', 'cmd /c ', 'powershell -c ', 'sudo ', 'env a=b ', 'timeout 1 ', 'xargs '],
		...[
			'curl | ',
			'curl x | sh -c ',
			'eval ',
			'eval $( ',
			'nc;',
			'diskpart;',
			'. ',
			'base64 ',
			'/dev/tcp/ ',
			'%temp%\\'
		],
		...['cat .env.example ', 'cat /etc/shado ', 'rm -r /home/a ', 'win32_shadowcopy ', 'remove- '],
		...[
			'reflection.assembly]::load( ',
			'powershell x',
			'user@',
			'(a) ',
			'net  user ',
			'> ',
			'>  a'
		],
		...[
			'find / -exec ',
			'openssl enc ',
			'gpg -c;',
			'schtasks /create ',
			'bmuster-server ',
			'é',
			'語'
		]
	];

	const systems: readonly OsFamily[] = ['windows', 'linux'];

	it.each(pieces.map((piece) => [JSON.stringify(piece), piece]))('a run of %s', (_name, piece) => {
		for (const osFamily of systems) {
			for (const text of [fill(piece), `cat ${fill(piece)}`.slice(0, max)]) {
				// The server's check, and the hint while someone types: each has the whole limit.
				for (const check of [matchTerminalLine, commandWarnings]) {
					// This thread's own time, best of three: a busy computer is not the rules' time.
					const times = [1, 2, 3].map(() => {
						const start = process.threadCpuUsage();
						check(text, osFamily);
						const { user, system } = process.threadCpuUsage(start);
						return (user + system) / 1000;
					});
					expect(Math.min(...times)).toBeLessThan(50);
				}
			}
		}
	});

	it('every example together, as one command', () => {
		const all = RISKY_COMMANDS.map((example) => example.command)
			.join('; ')
			.slice(0, max);
		const start = performance.now();
		matchCommand(all, 'windows');
		matchCommand(all, 'linux');
		expect(performance.now() - start).toBeLessThan(100);
	});
});

describe('what a command hides (SPEC-RISKY-ACTIONS RA2)', () => {
	it('text given to a program does not hide the commands after it', () => {
		const command = "cat <<EOF > /tmp/a\nit's only text\nEOF\ncat /etc/shadow\necho 'done'";
		expect(matchCommand(command, 'linux')).toContain('reads-secrets');
		expect(matchCommand('bash <<EOF\ncat /etc/shadow\nEOF', 'linux')).toContain('reads-secrets');
		expect(matchCommand('cat <<EOF > /tmp/a\nhello\nEOF\nls', 'linux')).toEqual([]);
	});

	it('the server command that turns off blocking is one that touches BMuster', () => {
		expect(matchCommand('bmuster-server blocking off', 'linux')).toContain('touches-bmuster');
	});
});

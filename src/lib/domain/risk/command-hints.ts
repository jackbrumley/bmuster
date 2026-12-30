/**
 * The hints on the approval card (SPEC-MCP 11.1, SPEC-RISKY-ACTIONS "The rules"). Browser-safe.
 *
 * They are wider than the rules: an ordinary `apt upgrade` deserves a hint and never a hold. They
 * help a person read; they are never the boundary, which is the person's approval.
 */
import type { OsFamily } from '../machines/machine.ts';
import { matchCommand, RISK_RULES } from './rules.ts';
import { DOWNLOAD_PROGRAMS, TEXT_RUNNERS } from './step-actions.ts';

function anyWord(words: readonly string[]): RegExp {
	return new RegExp(`\\b(?:${words.join('|')})\\b`, 'iu');
}

const CHANGES: readonly RegExp[] = [
	/\b(rm|rmdir|del|erase|mv|Remove-Item|Move-Item|Rename-Item|New-Item|Set-Content|Out-File|chmod|chown|truncate|mkfs|dd|kill|pkill|killall|taskkill|Stop-Process|shutdown|reboot|Restart-Computer|Stop-Computer|Stop-Service|Restart-Service|Set-Service|Set-ItemProperty|apt|apt-get|dnf|yum|pacman|snap|winget|choco|msiexec|useradd|userdel|passwd|net\s+user|crontab)\b/iu,
	/\bsystemctl\s+(stop|start|restart|reload|disable|enable|mask|kill)\b/iu,
	/\bsc(\.exe)?\s+(stop|start|config|delete|create)\b/iu,
	/\breg(\.exe)?\s+(add|delete|import)\b/iu,
	/(^|[^<>2&])>{1,2}\s*[^\s&|]/u
];

const DOWNLOADS: readonly RegExp[] = [
	anyWord([...DOWNLOAD_PROGRAMS, 'DownloadString', 'DownloadFile', 'bitsadmin', 'certutil'])
];

const HIDDEN: readonly RegExp[] = [
	/(^|\s)-(e|ec|en|enc|enco|encod|encode|encoded|encodedc|encodedcommand)\s/iu,
	/base64\s+(-d|--decode)/iu,
	/FromBase64String/iu,
	anyWord([...TEXT_RUNNERS, 'eval']),
	/\|\s*(sh|bash|zsh|python3?|perl|powershell|pwsh)\b/iu
];

const HINTS: readonly { patterns: readonly RegExp[]; hint: string }[] = [
	{ patterns: CHANGES, hint: 'It may change files, settings or services.' },
	{ patterns: DOWNLOADS, hint: 'It downloads something from the network, and may run it.' },
	{
		patterns: HIDDEN,
		hint: 'It runs hidden or generated content: what runs is not all written out here.'
	},
	{
		patterns: [/bmuster/iu],
		hint: "It touches BMuster's own agent or service. If the agent stops, the result is lost."
	}
];

/** What to check before approving a command: the hints, then the reason of every rule it matches. */
export function commandWarnings(command: string, osFamily: OsFamily): string[] {
	const matched = matchCommand(command, osFamily);
	return [
		...HINTS.filter(({ patterns }) => patterns.some((pattern) => pattern.test(command))).map(
			({ hint }) => hint
		),
		...RISK_RULES.filter((rule) => matched.includes(rule.id)).map((rule) => rule.reason)
	];
}

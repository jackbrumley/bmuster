/**
 * The risky-action rules (SPEC-RISKY-ACTIONS part 1): **security work**. One list, used for
 * commands, saved commands, AI requests, files and terminals. Browser-safe.
 *
 * A pattern can always be written another way, so a match is a reason to look and no match is
 * never a reason to trust. A result names rules only: it never carries the command, the path or
 * anything typed.
 */
import type { OsFamily } from '../machines/machine.ts';
import { makesWayBackIn, opensWayOut, runsHiddenContent } from './control-detectors.ts';
import {
	destroysData,
	hidesTracks,
	readsSecrets,
	touchesBmuster,
	turnsOffProtection
} from './damage-detectors.ts';
import type { Detector } from './detector.ts';
import { looksAround, reconnaissanceKindsIn } from './reconnaissance.ts';
import { looseText, parseCommand, shellFamily } from './command-parse.ts';

type RiskLevel = 'watch' | 'hold';

/** What an admin may set a rule to. */
export type RiskOverride = 'off' | RiskLevel;

type RiskRule = {
	/** Stored with every event and override: never rename one. */
	id: string;
	name: string;
	/** Why an action was marked, as the person who asked and the approver read it. */
	reason: string;
	systems: readonly ('windows' | 'linux')[];
	level: RiskLevel;
};

const BOTH = ['windows', 'linux'] as const;

export const RISK_RULES = [
	{
		id: 'reads-secrets',
		name: 'Reads secrets',
		reason: 'It reads or copies passwords, private keys or other secrets.',
		systems: BOTH,
		level: 'hold'
	},
	{
		id: 'turns-off-protection',
		name: 'Turns off protection',
		reason: 'It turns off or weakens antivirus, the firewall or another protection.',
		systems: BOTH,
		level: 'hold'
	},
	{
		id: 'hides-tracks',
		name: 'Hides tracks',
		reason: 'It clears or stops the records of what happened on the machine.',
		systems: BOTH,
		level: 'hold'
	},
	{
		id: 'destroys-data',
		name: 'Destroys data or copies',
		reason: 'It wipes a disk, or deletes or encrypts many files or their backups.',
		systems: BOTH,
		level: 'hold'
	},
	{
		id: 'makes-way-back-in',
		name: 'Makes a way back in',
		reason: 'It adds an administrator, a sign-in key or something that starts by itself.',
		systems: BOTH,
		level: 'hold'
	},
	{
		id: 'runs-hidden-content',
		name: 'Runs a download or hidden content',
		reason: 'It runs something straight from the network, or something its text does not show.',
		systems: BOTH,
		level: 'hold'
	},
	{
		id: 'opens-way-out',
		name: 'Opens a way out',
		reason: 'It opens a tunnel or gives another computer control of this machine.',
		systems: BOTH,
		level: 'hold'
	},
	{
		id: 'looks-around',
		name: 'Looks around',
		reason: 'It lists accounts, rights and other machines, as an intruder does first.',
		systems: BOTH,
		level: 'watch'
	},
	{
		id: 'touches-bmuster',
		name: 'Touches BMuster',
		reason: 'It stops, changes or removes BMuster, or reads its data.',
		systems: BOTH,
		level: 'hold'
	}
] as const satisfies readonly RiskRule[];

export type RiskRuleId = (typeof RISK_RULES)[number]['id'];

const DETECTORS: Readonly<Record<RiskRuleId, Detector>> = {
	'reads-secrets': readsSecrets,
	'turns-off-protection': turnsOffProtection,
	'hides-tracks': hidesTracks,
	'destroys-data': destroysData,
	'makes-way-back-in': makesWayBackIn,
	'runs-hidden-content': runsHiddenContent,
	'opens-way-out': opensWayOut,
	'looks-around': looksAround,
	'touches-bmuster': touchesBmuster
};

/** The built-in rules a command matches, in the order of the list. macOS follows the Linux rules. */
export function matchCommand(command: string, osFamily: OsFamily): RiskRuleId[] {
	const parsed = parseCommand(command, shellFamily(osFamily));
	const system = osFamily === 'windows' ? 'windows' : 'linux';
	return RISK_RULES.filter(
		(rule) => rule.systems.includes(system) && DETECTORS[rule.id](parsed)
	).map((rule) => rule.id);
}

/** What stands before a typed command on the screen. Every repeat is bounded or runs to one mark. */
const PROMPTS = [
	/^(?:\([\w.-]{1,64}\) )?(?:PS )?[a-z]:\\[^<>|&"]{0,260}>\s?/iu,
	/^(?:\([\w.-]{1,64}\) )?\[?[\w.-]{1,64}@[^$#%|;&'"]{0,260}[$#%]\s/u,
	/^(?:[a-z]{0,8}sh-[\d.]{1,8})?[$#%❯➜]\s/u
] as const;

/**
 * The built-in rules a line at a shell matches: the line as it was typed, or as the screen shows
 * it with its prompt in front. The caller drops the line from memory straight after this.
 */
export function matchTerminalLine(line: string, osFamily: OsFamily): RiskRuleId[] {
	const shown = line.trim();
	const prompt = PROMPTS.map((pattern) => pattern.exec(shown)?.[0]).find(
		(found) => found !== undefined
	);
	return matchCommand(prompt === undefined ? shown : shown.slice(prompt.length), osFamily);
}

/**
 * The kinds of looking around in one command or terminal line. "Looks around" matches by itself
 * when one command has `RECONNAISSANCE_KINDS_NEEDED` of them (reconnaissance.ts). A caller that counts over several
 * commands collects the different kinds of one account within `RECONNAISSANCE_WINDOW_MS`, and
 * reports the rule when they reach the same number. Repeating one command adds nothing.
 */
export function reconnaissanceKinds(line: string, osFamily: OsFamily): string[] {
	return reconnaissanceKindsIn(parseCommand(line, shellFamily(osFamily)));
}

/** A rule an admin added: a plain phrase, never a pattern. */
export type RiskPhrase = { id: string; phrase: string };

/**
 * The ids of the added rules whose phrase is in the text, whatever the capitals and spaces. It
 * looks at the text as written and without quotes and escapes. An empty phrase matches nothing.
 */
export function matchPhrases(text: string, phrases: readonly RiskPhrase[]): string[] {
	const plain = (value: string): string => value.toLowerCase().replace(/\s+/gu, ' ').trim();
	const texts = [plain(text), looseText(text, 'windows'), looseText(text, 'unix')];
	return phrases
		.filter(({ phrase }) => {
			const wanted = plain(phrase);
			return wanted !== '' && texts.some((written) => written.includes(wanted));
		})
		.map(({ id }) => id);
}

export type EffectiveMatch = { id: string; level: RiskLevel };

/**
 * The matches that count, with the level each has now. `levels` holds what admins set: another
 * level for a built-in rule, and the level of every rule they added. A rule set to off is left
 * out. An added rule without a level throws, so the caller holds the action.
 */
export function effectiveMatches(
	matched: readonly string[],
	levels: ReadonlyMap<string, RiskOverride>
): EffectiveMatch[] {
	const matches: EffectiveMatch[] = [];
	for (const id of new Set(matched)) {
		const level = levels.get(id) ?? RISK_RULES.find((rule) => rule.id === id)?.level;
		if (level === undefined) {
			throw new Error(`The risky-action rule ${id} has no level.`);
		}
		if (level !== 'off') {
			matches.push({ id, level });
		}
	}
	return matches;
}

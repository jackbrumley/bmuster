/**
 * Reads a command the way the risky-action rules need it (SPEC-RISKY-ACTIONS): its programs, their
 * arguments and what is piped or written where. Browser-safe.
 *
 * It sees through what a shell ignores and that is cheap to undo: capitals, repeated spaces, caret,
 * backtick and backslash escapes, quotes inside words, full paths and `.exe`. It is not a shell and
 * does not try to defeat real obfuscation. Every step reads the text once, left to right; text
 * inside `sh -c`, `cmd /c` and `$( )` is read again at most `MAX_DEPTH` times.
 */
import type { OsFamily } from '../machines/machine.ts';

/** Whose shells read the command. macOS follows the Linux rules. */
export type ShellFamily = 'windows' | 'unix';

export function shellFamily(osFamily: OsFamily): ShellFamily {
	return osFamily === 'windows' ? 'windows' : 'unix';
}

type Redirect = { kind: 'write' | 'append' | 'read'; target: string };

/** One program with its arguments. */
export type Step = {
	/** The program's name, without its folder and `.exe`. */
	program: string;
	/** Its arguments in lower case, without quotes and escapes. */
	args: string[];
	/** The same arguments as they were typed: `ssh -R` and `ssh -r` differ. */
	typedArgs: string[];
	/** Every word, with `sudo`, `VAR=value` and the like still in front. */
	words: string[];
	redirects: Redirect[];
	/** Steps with the same number are joined by `|`, in order. */
	pipeline: number;
};

export type ParsedCommand = {
	family: ShellFamily;
	steps: Step[];
	/** Every program in it, for a test that needs two programs together. */
	programs: ReadonlySet<string>;
	/** The whole text in lower case, without quotes and escapes, one space between words. */
	text: string;
};

const MAX_DEPTH = 3;

type RawStep = { words: string[]; redirects: Redirect[]; pipeline: number };

/** Taken as one word, not as a block: `{default}`, `{}` and `${HOME}`. */
const BRACED_WORD = /\{[\w-]{0,64}\}/y;
const BRACED_VARIABLE = /\$\{[^}\s]{0,64}\}/y;

function matchAt(pattern: RegExp, text: string, at: number): string | undefined {
	pattern.lastIndex = at;
	return pattern.exec(text)?.[0];
}

/** Whether the character here only says that the next one is an ordinary character. */
function escaped(text: string, at: number, family: ShellFamily, inDouble: boolean): boolean {
	const char = text[at];
	const next = text[at + 1];
	if (next === undefined) {
		return false;
	}
	if (family === 'unix') {
		return char === '\\' && (!inDouble || '"$`\\'.includes(next));
	}
	return char === '`' || (char === '^' && !inDouble);
}

class Splitter {
	readonly steps: RawStep[] = [];
	private words: string[] = [];
	private redirects: Redirect[] = [];
	private word = '';
	private inWord = false;
	private pending: Redirect['kind'] | undefined = undefined;
	private pipeline = 0;
	private pipelines = 0;
	private readonly outer: number[] = [];

	get atWordStart(): boolean {
		return !this.inWord;
	}

	add(text: string): void {
		this.word += text;
		this.inWord = true;
	}

	endWord(): void {
		if (!this.inWord) {
			return;
		}
		if (this.pending !== undefined) {
			this.redirects.push({ kind: this.pending, target: this.word });
			this.pending = undefined;
		} else if (this.word !== '$' && this.word !== '@') {
			this.words.push(this.word);
		}
		this.word = '';
		this.inWord = false;
	}

	/** `2>` and `&>`: the number belongs to the redirect, not to the arguments. */
	redirect(kind: Redirect['kind']): void {
		if (/^\d{1,3}$/u.test(this.word)) {
			this.word = '';
			this.inWord = false;
		}
		this.endWord();
		this.pending = kind;
	}

	endStep(): void {
		this.endWord();
		this.pending = undefined;
		if (this.words.length > 0 || this.redirects.length > 0) {
			this.steps.push({
				words: this.words,
				redirects: this.redirects,
				pipeline: this.pipeline
			});
			this.words = [];
			this.redirects = [];
		}
	}

	endPipeline(): void {
		this.endStep();
		this.pipelines += 1;
		this.pipeline = this.pipelines;
	}

	open(): void {
		this.endStep();
		this.outer.push(this.pipeline);
	}

	close(): void {
		this.endStep();
		this.pipeline = this.outer.pop() ?? this.pipeline;
	}
}

/** Reads a quoted part from its opening quote; returns where it ends. */
function readQuoted(text: string, start: number, family: ShellFamily, into: Splitter): number {
	const quote = text[start];
	let at = start + 1;
	let content = '';
	while (at < text.length && text[at] !== quote) {
		if (quote === '"' && escaped(text, at, family, true)) {
			at += 1;
		}
		content += text[at] ?? '';
		at += 1;
	}
	into.add(content);
	return at + 1;
}

/** Reads `<` or `>` and what belongs to it; returns where the target starts. */
function readRedirect(text: string, start: number, into: Splitter): number {
	const char = text[start];
	let at = start + 1;
	if (char === '<') {
		if (text[at] === '<') {
			// A here-document: its marker is a plain word.
			while (text[at] === '<' || text[at] === '-') at += 1;
			into.endWord();
			return at;
		}
		into.redirect('read');
		return at;
	}
	const append = text[at] === '>';
	if (append) at += 1;
	if (text[at] === '&') {
		at += 1;
		if (/[\d-]/u.test(text[at] ?? '')) {
			// `2>&1` joins two outputs and writes no file.
			into.redirect('write');
			into.add('');
			into.endWord();
			return at + 1;
		}
	}
	into.redirect(append ? 'append' : 'write');
	return at;
}

/** Whether `{` or `}` starts or ends a block here, rather than being part of a word. */
function isBlockBrace(family: ShellFamily, into: Splitter): boolean {
	return family === 'windows' || into.atWordStart;
}

function split(text: string, family: ShellFamily): RawStep[] {
	const into = new Splitter();
	const lastQuote: Record<string, number> = {
		"'": text.lastIndexOf("'"),
		'"': text.lastIndexOf('"')
	};
	let at = 0;
	while (at < text.length) {
		const char = text[at] ?? '';
		const braced =
			char === '$'
				? matchAt(BRACED_VARIABLE, text, at)
				: char === '{' && into.atWordStart
					? matchAt(BRACED_WORD, text, at)
					: undefined;
		if (braced !== undefined) {
			into.add(braced);
			at += braced.length;
		} else if (escaped(text, at, family, false)) {
			// An escaped line end joins two lines; any other escaped character is itself.
			const next = text[at + 1] ?? '';
			if (next !== '\n' && next !== '\r') into.add(next);
			at += next === '\r' && text[at + 2] === '\n' ? 3 : 2;
		} else if ((lastQuote[char] ?? -1) > at) {
			at = readQuoted(text, at, family, into);
		} else if (char === '#' && into.atWordStart) {
			// A comment runs to the end of its line.
			const end = text.indexOf('\n', at);
			at = end === -1 ? text.length : end;
		} else if (char === '<' || char === '>') {
			at = readRedirect(text, at, into);
		} else if (char === '|' && text[at + 1] !== '|') {
			into.endStep();
			at += 1;
		} else if (char === '&' && text[at + 1] === '>') {
			at += 1;
		} else if (char === '\n' || char === '\r' || char === ';' || char === '&' || char === '|') {
			into.endPipeline();
			at += char === '|' ? 2 : 1;
		} else if (char === '(') {
			into.open();
			at += 1;
		} else if (char === ')') {
			into.close();
			at += 1;
		} else if ((char === '{' || char === '}') && isBlockBrace(family, into)) {
			into.endStep();
			at += 1;
		} else if (char === '`' && family === 'unix') {
			into.endStep();
			at += 1;
		} else if (/\s/u.test(char)) {
			into.endWord();
			at += 1;
		} else {
			into.add(char);
			at += 1;
		}
	}
	into.endStep();
	return into.steps;
}

/** Words that only say how the next program runs, and their options that take a value. */
const WRAPPERS: Readonly<Record<string, readonly string[]>> = {
	if: [],
	then: [],
	else: [],
	elif: [],
	while: [],
	until: [],
	do: [],
	'!': [],
	time: [],
	nohup: [],
	setsid: [],
	exec: [],
	command: [],
	builtin: [],
	call: [],
	sudo: ['-u', '-g', '-h', '-p', '-c', '-d', '-r', '-t'],
	doas: ['-u', '-c'],
	env: ['-u', '-c'],
	nice: ['-n'],
	ionice: ['-c', '-n'],
	stdbuf: [],
	timeout: ['-k', '-s'],
	xargs: ['-n', '-i', '-p', '-l', '-d', '-s'],
	npx: ['-p'],
	start: ['/d']
};

const ASSIGNMENT = /^[a-z_]\w{0,63}=/iu;

export function programName(word: string): string {
	const name = word.toLowerCase().split(/[\\/]/u).at(-1) ?? '';
	return name.replace(/\.(?:exe|com|cmd|bat)$/u, '');
}

/** Where the program is among a step's words, behind wrappers and assignments. */
function programIndex(words: readonly string[], family: ShellFamily): number {
	let at = 0;
	if (words[0]?.startsWith('$') === true && (words[1] === '=' || words[1] === '+=')) {
		at = 2;
	}
	while (at < words.length) {
		const word = words[at] ?? '';
		if (family === 'unix' && ASSIGNMENT.test(word)) {
			at += 1;
			continue;
		}
		const wrapper = programName(word);
		const withValue = Object.hasOwn(WRAPPERS, wrapper) ? WRAPPERS[wrapper] : undefined;
		if (withValue === undefined) {
			return at;
		}
		let next = at + 1;
		while (next < words.length) {
			const option = (words[next] ?? '').toLowerCase();
			if (option.startsWith('-') || (wrapper === 'start' && /^(?:\/[a-z]{1,12})?$/u.test(option))) {
				next += withValue.includes(option) ? 2 : 1;
			} else {
				break;
			}
		}
		// `timeout 30 program`: the time comes first.
		if (wrapper === 'timeout') next += 1;
		if (next >= words.length) {
			return at;
		}
		at = next;
	}
	return Math.max(0, words.length - 1);
}

function toStep(raw: RawStep, family: ShellFamily): Step {
	const typed = [...raw.words];
	// `$x=program`: the program follows the equals sign.
	const first = typed[0] ?? '';
	const equals = first.indexOf('=');
	if (family === 'windows' && first.startsWith('$') && equals > 0 && equals < first.length - 1) {
		typed[0] = first.slice(equals + 1);
	}
	const at = programIndex(typed, family);
	const typedArgs = typed.slice(at + 1);
	return {
		program: programName(typed[at] ?? ''),
		args: typedArgs.map((word) => word.toLowerCase()),
		typedArgs,
		words: raw.words.map((word) => word.toLowerCase()),
		redirects: raw.redirects.map(({ kind, target }) => ({ kind, target: target.toLowerCase() })),
		pipeline: raw.pipeline
	};
}

export const UNIX_SHELLS: ReadonlySet<string> = new Set([
	'sh',
	'bash',
	'zsh',
	'dash',
	'ksh',
	'ash',
	'su'
]);
const POWERSHELLS: ReadonlySet<string> = new Set(['powershell', 'pwsh']);

export function isUnixShell(program: string): boolean {
	return UNIX_SHELLS.has(program);
}

export function isPowerShell(program: string): boolean {
	return POWERSHELLS.has(program);
}

type Inner = { text: string; family: ShellFamily };

/** The command text a step hands to a shell: `sh -c "…"`, `cmd /c …`, `powershell -Command …`. */
function shellText(words: readonly string[]): Inner | undefined {
	for (const [index, word] of words.entries()) {
		const program = programName(word);
		const rest = words.slice(index + 1, index + 12).map((next) => next.toLowerCase());
		if (isUnixShell(program)) {
			const option = rest.findIndex((next) => /^-[a-z]{0,6}c$/u.test(next));
			const text = words[index + option + 2];
			return option === -1 || text === undefined ? undefined : { text, family: 'unix' };
		}
		if (program === 'cmd' || isPowerShell(program)) {
			const option = rest.findIndex((next) =>
				program === 'cmd'
					? /^\/[ck]$/u.test(next)
					: /^[-/]c(?:o(?:m(?:m(?:and?)?)?)?)?$/u.test(next)
			);
			return option === -1
				? undefined
				: { text: words.slice(index + option + 2).join(' '), family: 'windows' };
		}
		// Only the program itself and the first words after it can name a shell (`docker exec x sh -c`).
		if (index >= 12) return undefined;
	}
	return undefined;
}

function innerTexts(raw: RawStep, family: ShellFamily): Inner[] {
	const inner: Inner[] = [];
	const handed = shellText(raw.words);
	if (handed !== undefined) {
		inner.push(handed);
	}
	for (const word of raw.words) {
		// A quoted `$(…)` still runs.
		if (word !== handed?.text && word.includes('$(')) {
			inner.push({ text: word, family });
		}
	}
	return inner;
}

function collect(text: string, family: ShellFamily, depth: number, pipelineOffset: number): Step[] {
	const steps: Step[] = [];
	let highest = pipelineOffset;
	const inner: Inner[] = [];
	for (const raw of split(text, family)) {
		const step = toStep(raw, family);
		step.pipeline += pipelineOffset;
		highest = Math.max(highest, step.pipeline);
		steps.push(step);
		if (depth < MAX_DEPTH) {
			inner.push(...innerTexts(raw, family));
		}
	}
	for (const { text: nested, family: nestedFamily } of inner) {
		const found = collect(nested, nestedFamily, depth + 1, highest + 1);
		for (const step of found) {
			highest = Math.max(highest, step.pipeline);
			steps.push(step);
		}
	}
	return steps;
}

/** The text in lower case, without quotes and escapes, one space between words. */
export function looseText(text: string, family: ShellFamily): string {
	const bare = family === 'windows' ? text.replace(/["'`^]/gu, '') : text.replace(/["'\\]/gu, '');
	return bare.toLowerCase().replace(/\s+/gu, ' ').trim();
}

/** The command without the lines given to a program after `<<EOF`. */
function withoutHereText(command: string): string {
	if (!command.includes('<<')) {
		return command;
	}
	const kept: string[] = [];
	let end: string | undefined;
	for (const line of command.split('\n')) {
		if (end !== undefined) {
			if (line.trim() === end) end = undefined;
			continue;
		}
		kept.push(line);
		end = /<<-?\s{0,8}["'\\]?(\w{1,64})/u.exec(line)?.[1];
	}
	// Without its end it is not such a text: nothing is left out.
	return end === undefined ? kept.join('\n') : command;
}

export function parseCommand(command: string, family: ShellFamily): ParsedCommand {
	const steps = collect(command, family, 0, 0);
	const plain = family === 'unix' ? withoutHereText(command) : command;
	if (plain !== command) {
		// Read both ways: the text may be fed to a shell, and a quote in it hides what comes after.
		steps.push(...collect(plain, family, 0, steps.length + 1));
	}
	return {
		family,
		steps,
		programs: new Set(steps.map((step) => step.program)),
		text: looseText(command, family)
	};
}

/**
 * The words every risky-action detector is written in: a test of one step, and small questions about
 * its arguments (SPEC-RISKY-ACTIONS). Browser-safe.
 */
import type { ParsedCommand, Step } from './command-parse.ts';

export type Detector = (command: ParsedCommand) => boolean;

type StepTest = (step: Step, command: ParsedCommand) => boolean;

export function anyStep(...tests: readonly StepTest[]): Detector {
	return (command) => command.steps.some((step) => tests.some((test) => test(step, command)));
}

export function has(step: Step, ...words: readonly string[]): boolean {
	return words.every((word) => step.args.includes(word));
}

export function hasAny(step: Step, words: readonly string[]): boolean {
	return words.some((word) => step.args.includes(word));
}

export function argText(step: Step): string {
	return step.args.join(' ');
}

/** The value after an option, or after `option:`, in PowerShell or `reg`; '' when there is none. */
export function valueOf(step: Step, option: string): string {
	const at = step.args.indexOf(option);
	if (at !== -1) {
		return step.args[at + 1] ?? '';
	}
	const joined = step.args.find((arg) => arg.startsWith(`${option}:`));
	return joined?.slice(option.length + 1) ?? '';
}

export function isInlineCode(step: Step): boolean {
	return (
		/^(?:python[\d.]{0,5}|perl|ruby|node|php)$/u.test(step.program) &&
		hasAny(step, ['-c', '-e', '-r'])
	);
}

/** Writes a value to the Windows registry. */
export function setsRegistry(step: Step): boolean {
	return (
		(step.program === 'reg' && has(step, 'add')) ||
		['set-itemproperty', 'new-itemproperty', 'sp'].includes(step.program)
	);
}

export const SHELL_PROGRAM = /\/(?:sh|bash|dash|zsh)$/u;

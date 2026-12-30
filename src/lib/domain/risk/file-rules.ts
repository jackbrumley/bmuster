/**
 * The risky-action rules for the Files tab (SPEC-RISKY-ACTIONS "Where it looks"). Browser-safe.
 */
import type { OsFamily } from '../machines/machine.ts';
import { RISK_RULES, type RiskRuleId } from './rules.ts';
import {
	isApplicationSecret,
	isBmusterData,
	isBmusterPath,
	isInBackups,
	isProtectionPath,
	isSecretFolder,
	isSecurityLog,
	isShellHistory,
	isSignInPath,
	isStartUpPath,
	isSystemSecret,
	isWholeSystem
} from './sensitive-paths.ts';

export type FileRiskAction = {
	action: 'list' | 'download' | 'upload' | 'rename' | 'delete' | 'new-folder';
	/** The whole path. */
	path: string;
	/** Where a rename puts it; null for everything else. */
	newPath: string | null;
	osFamily: OsFamily;
};

type PathTest = (path: string) => boolean;

const isSecret: PathTest = (path) =>
	isSystemSecret(path) || isApplicationSecret(path) || isSecretFolder(path);

/** Changing one of these places, by an upload over it, a rename or a deletion. */
const CHANGES: readonly (readonly [RiskRuleId, PathTest])[] = [
	['turns-off-protection', isProtectionPath],
	['hides-tracks', (path) => isSecurityLog(path) || isShellHistory(path)],
	['makes-way-back-in', (path) => isSignInPath(path) || isStartUpPath(path)],
	['touches-bmuster', isBmusterPath]
];

function testsFor(action: FileRiskAction['action']): readonly (readonly [RiskRuleId, PathTest])[] {
	switch (action) {
		case 'list':
			// Names only: opening a folder shows no contents.
			return [];
		case 'download':
			return [
				['reads-secrets', isSecret],
				['touches-bmuster', isBmusterData]
			];
		case 'upload':
			// A new file in a backup folder is a backup.
			return CHANGES;
		case 'rename':
		case 'delete':
			return [...CHANGES, ['destroys-data', (path) => isInBackups(path) || isWholeSystem(path)]];
		case 'new-folder':
			return [['touches-bmuster', isBmusterPath]];
	}
}

/** The built-in rules a file action matches, in the order of the list. */
export function matchFileAction(asked: FileRiskAction): RiskRuleId[] {
	const { action, path, newPath, osFamily } = asked;
	// A backslash is an ordinary character in a Linux name, not a separator.
	const asWritten = (text: string): string =>
		osFamily === 'windows' ? text : text.replaceAll('\\', '_');
	const old = asWritten(path);
	const paths = newPath === null ? [old] : [old, asWritten(newPath)];
	const matched = new Set(
		testsFor(action)
			.filter(([, test]) => paths.some(test))
			.map(([id]) => id)
	);
	// Under another name a secret would be downloaded without a word. `.env` to `.env.old` stays one.
	if (newPath !== null && isSecret(old) && !isSecret(asWritten(newPath))) {
		matched.add('reads-secrets');
	}
	return RISK_RULES.map((rule) => rule.id).filter((id) => matched.has(id));
}

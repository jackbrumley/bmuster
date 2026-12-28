import { displayChoices, type DisplayPlace } from '#lib/domain/desktop/displays.ts';

/**
 * The display last picked on a machine (SPEC-PHONE-SESSIONS part A, 5): kept
 * in this browser, per machine, so a new session opens on it again. Only a
 * person's own pick is saved. Storage can be blocked (private windows, site
 * data off): then every session opens on the display the machine offers.
 */
export type DisplayMemory = {
	read: () => string | undefined;
	save: (id: string) => void;
};

const STORAGE_PREFIX = 'bmuster.desktop.display.';

export function displayMemory(machineId: string): DisplayMemory {
	const key = STORAGE_PREFIX + machineId;
	return {
		read: () => {
			try {
				const id = localStorage.getItem(key);
				return id === null || id === '' ? undefined : id;
			} catch {
				return undefined;
			}
		},
		save: (id) => {
			try {
				localStorage.setItem(key, id);
			} catch {
				// A per-viewer convenience: the next session opens on the machine's own choice.
			}
		}
	};
}

/** A share link's guest: nothing is read and nothing is left behind. */
export const NO_DISPLAY_MEMORY: DisplayMemory = {
	read: () => undefined,
	save: () => undefined
};

/** The remembered display to ask for: one the machine offers now and does not show already. */
export function rememberedPick(
	saved: string | undefined,
	offered: { list: readonly DisplayPlace[]; current: string; allScreens: boolean }
): string | undefined {
	const choices = displayChoices(offered.list, offered.allScreens);
	return saved !== offered.current && choices.some((choice) => choice.value === saved)
		? saved
		: undefined;
}

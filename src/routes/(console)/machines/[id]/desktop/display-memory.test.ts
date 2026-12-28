import { describe, expect, it, vi } from 'vitest';
import { displayMemory, NO_DISPLAY_MEMORY, rememberedPick } from './display-memory.ts';

// SPEC-PHONE-SESSIONS PS5.

const LEFT = { id: 'L', name: 'Left', x: 0, y: 0, width: 256, height: 128 };
const RIGHT = { id: 'R', name: 'Right', x: 256, y: 0, width: 128, height: 64 };
const BOTH = { list: [LEFT, RIGHT], current: 'L', allScreens: true };

describe('the remembered display', () => {
	it('PS5: is kept per machine in this browser, and nothing until one was picked', () => {
		const items = new Map<string, string>();
		vi.stubGlobal('localStorage', {
			getItem: (key: string) => items.get(key) ?? null,
			setItem: (key: string, value: string) => {
				items.set(key, value);
			}
		});
		expect(displayMemory('m-1').read()).toBeUndefined();
		displayMemory('m-1').save('R');
		expect(displayMemory('m-1').read()).toBe('R');
		expect(displayMemory('m-2').read()).toBeUndefined();
		// Nothing a person could have picked.
		items.set('bmuster.desktop.display.m-1', '');
		expect(displayMemory('m-1').read()).toBeUndefined();
	});

	it('PS5: with storage blocked nothing is remembered, and saving does not throw', () => {
		const blocked = () => {
			throw new Error('SecurityError: storage is blocked');
		};
		vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked });
		expect(displayMemory('m-1').read()).toBeUndefined();
		expect(() => {
			displayMemory('m-1').save('R');
		}).not.toThrow();
	});

	it('PS5: a share link guest keeps and reads nothing', () => {
		const setItem = vi.fn();
		vi.stubGlobal('localStorage', { getItem: () => 'R', setItem });
		NO_DISPLAY_MEMORY.save('R');
		expect(setItem).not.toHaveBeenCalled();
		expect(NO_DISPLAY_MEMORY.read()).toBeUndefined();
	});

	it('PS5: is picked only while the machine offers it and does not show it already', () => {
		expect(rememberedPick('R', BOTH)).toBe('R');
		expect(rememberedPick(undefined, BOTH)).toBeUndefined();
		expect(rememberedPick('L', BOTH)).toBeUndefined();
		expect(rememberedPick('gone', BOTH)).toBeUndefined();
		expect(rememberedPick('all', BOTH)).toBe('all');
		expect(rememberedPick('all', { ...BOTH, allScreens: false })).toBeUndefined();
		expect(rememberedPick('all', { ...BOTH, list: [LEFT] })).toBeUndefined();
	});
});

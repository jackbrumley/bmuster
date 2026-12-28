import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewerMessage } from '#lib/domain/desktop/messages.ts';
import { DetailView } from './detail-view.ts';

// SPEC-SHARP-PICTURE: what the agent hears about the view, and how often.

const region = (x: number) => ({ x, y: 0, width: 100, height: 100 });

describe('telling the agent what is on view', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	function start() {
		const sent: ViewerMessage[] = [];
		const view = new DetailView((message) => sent.push(message));
		view.update(1, region(0), 2);
		vi.advanceTimersByTime(140);
		return { sent, view };
	}

	it('waits for a zoom to stop, and says each view once', () => {
		const { sent, view } = start();
		expect(sent).toEqual([{ type: 'detail-view', generation: 1, region: region(0), zoom: 2 }]);
		view.update(1, region(0), 2);
		view.update(1, region(0), 2.5);
		vi.advanceTimersByTime(100);
		view.update(1, region(0), 3);
		vi.advanceTimersByTime(139);
		expect(sent).toHaveLength(1);
		vi.advanceTimersByTime(1);
		expect(sent.slice(1)).toEqual([
			{ type: 'detail-view', generation: 1, region: region(0), zoom: 3 }
		]);
	});

	it('keeps up with a pan ten times a second, ending on the last view', () => {
		const { sent, view } = start();
		vi.advanceTimersByTime(1000);
		for (let x = 1; x <= 50; x += 1) {
			view.update(1, region(x), 2);
			vi.advanceTimersByTime(10);
		}
		vi.advanceTimersByTime(100);
		const panned = sent.slice(1);
		expect(panned.length).toBeGreaterThanOrEqual(5);
		expect(panned.length).toBeLessThanOrEqual(7);
		expect(panned.at(-1)).toMatchObject({ region: region(50) });
	});

	it('says at once, and once, that the whole picture will do', () => {
		const { sent, view } = start();
		view.update(1, region(9), 2);
		view.update(1, undefined, 1);
		view.update(1, undefined, 1);
		vi.advanceTimersByTime(1000);
		expect(sent.slice(1)).toEqual([{ type: 'detail-view', generation: 1, region: null, zoom: 1 }]);
	});
});

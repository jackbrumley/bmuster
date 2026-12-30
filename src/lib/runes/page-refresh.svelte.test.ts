import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { LIVE_EVENT } from '#lib/schemas/commands/approvals.ts';
import { FakeEventSource, feed } from '#tests/helpers/fake-event-source.ts';
import ServerClockFrame from '#tests/helpers/server-clock-frame.svelte';
import { connectLive } from './live-events.ts';
import { createRefresher } from './refresher.ts';
import { tellOfUse } from './use-of-page.ts';

const FAKED = [
	'setTimeout',
	'clearTimeout',
	'setInterval',
	'clearInterval',
	'performance',
	'Date'
] as const;

beforeEach(() => {
	FakeEventSource.opened = [];
	vi.stubGlobal('EventSource', FakeEventSource);
	vi.useFakeTimers({ toFake: [...FAKED] });
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

/** A page whose loads take `loadMs`, on a server that answers while `up` says so. */
function openPage(loadMs: number, up: () => boolean = () => true) {
	let loading = 0;
	const load = vi.fn(async () => {
		loading += 1;
		expect(loading, 'one load at a time').toBe(1);
		await new Promise((resolve) => {
			setTimeout(resolve, loadMs);
		});
		loading -= 1;
	});
	const refresher = createRefresher(() => Promise.resolve(up()), load);
	return { load, refresher };
}

describe('a page loads its data again (SPEC-LIVE LV2)', () => {
	it('LV2: at once on a change, then at most every 3 seconds, and never misses the last', async () => {
		const { load, refresher } = openPage(0);
		refresher.ask();
		await vi.advanceTimersByTimeAsync(5);
		expect(load).toHaveBeenCalledOnce();
		for (let each = 0; each < 5; each += 1) refresher.ask();
		await vi.advanceTimersByTimeAsync(2_900);
		expect(load).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(200);
		expect(load).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(20_000);
		expect(load).toHaveBeenCalledTimes(2);
	});

	it('LV2: on a slow connection each load finishes before the next, so the page keeps up', async () => {
		const { load, refresher } = openPage(8_000);
		const changes = setInterval(refresher.ask, 1_000);
		await vi.advanceTimersByTimeAsync(40_000);
		clearInterval(changes);
		await vi.advanceTimersByTimeAsync(20_000);
		// Every one that started has finished (openPage checks that none overlapped).
		expect(load.mock.calls.length).toBeGreaterThanOrEqual(3);
		const settled = load.mock.calls.length;
		await vi.advanceTimersByTimeAsync(30_000);
		expect(load).toHaveBeenCalledTimes(settled);
	});

	it('LV2: a change while the person goes to another page shows once they are there', async () => {
		const { load, refresher } = openPage(500);
		refresher.hold(true);
		refresher.ask();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(load).not.toHaveBeenCalled();
		refresher.hold(false);
		await vi.advanceTimersByTimeAsync(100);
		expect(load).toHaveBeenCalledOnce();
		// A load the navigation cut off comes again.
		refresher.hold(true);
		refresher.hold(false);
		await vi.advanceTimersByTimeAsync(5_000);
		expect(load).toHaveBeenCalledTimes(2);
	});

	it('LV2: a server that does not answer never costs the person the open page', async () => {
		let up = false;
		const { load, refresher } = openPage(0, () => up);
		refresher.ask();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(load).not.toHaveBeenCalled();
		up = true;
		await vi.advanceTimersByTimeAsync(3_100);
		expect(load).toHaveBeenCalledOnce();
	});
});

describe('the live channel in the browser (SPEC-LIVE LV3)', () => {
	it('LV3: a hidden page has no stream; shown again it loads once and follows again', () => {
		const refresh = vi.fn();
		const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
		const stop = connectLive('/api/live', refresh);
		feed().send(LIVE_EVENT, { kind: 'changed' });
		expect(refresh).toHaveBeenCalledOnce();
		visibility.mockReturnValue('hidden');
		document.dispatchEvent(new Event('visibilitychange'));
		expect(feed().readyState).toBe(FakeEventSource.CLOSED);
		visibility.mockReturnValue('visible');
		document.dispatchEvent(new Event('visibilitychange'));
		expect(FakeEventSource.opened).toHaveLength(2);
		expect(refresh).toHaveBeenCalledTimes(2);
		stop();
	});

	it('LV3: a refused stream is tried again every 15 seconds until it is there', () => {
		const refresh = vi.fn();
		const stop = connectLive('/api/live', refresh);
		feed().refuse();
		vi.advanceTimersByTime(15_000);
		expect(FakeEventSource.opened).toHaveLength(2);
		expect(refresh).toHaveBeenCalledOnce();
		feed().refuse();
		vi.advanceTimersByTime(15_000);
		expect(FakeEventSource.opened).toHaveLength(3);
		feed().dispatchEvent(new Event('open'));
		vi.advanceTimersByTime(60_000);
		expect(FakeEventSource.opened).toHaveLength(3);
		stop();
	});
});

describe('who keeps a session going (SPEC-LIVE LV6)', () => {
	it('LV6: a key or a click tells the server, now and then; an open page alone never does', () => {
		const sent = vi.fn(() => Promise.resolve(Response.json({ kind: 'signed-in' })));
		vi.stubGlobal('fetch', sent);
		const stop = tellOfUse();
		vi.advanceTimersByTime(60 * 60_000);
		expect(sent).not.toHaveBeenCalled();
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' }));
		expect(sent).toHaveBeenCalledOnce();
		vi.advanceTimersByTime(6 * 60_000);
		window.dispatchEvent(new PointerEvent('pointerdown'));
		expect(sent).toHaveBeenCalledTimes(2);
		stop();
	});
});

describe("the server's time (SPEC-LIVE LV5)", () => {
	it("LV5: a page's time is the server's, whatever this computer's clock says", async () => {
		const loadedAtMs = Date.parse('2020-01-01T00:00:00.000Z');
		const { container, rerender } = await render(ServerClockFrame, { loadedAtMs });
		expect(container.textContent.trim()).toBe(String(loadedAtMs));
		vi.setSystemTime(new Date('2031-05-05T00:00:00.000Z'));
		await vi.advanceTimersByTimeAsync(10_000);
		expect(Number(container.textContent) - loadedAtMs).toBe(10_000);
		// Loaded again: the server's time counts from there.
		await rerender({ loadedAtMs: loadedAtMs + 60_000 });
		expect(Number(container.textContent)).toBe(loadedAtMs + 60_000);
	});
});

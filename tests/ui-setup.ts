import { afterEach } from 'vitest';

/**
 * No component test talks to a real server. A request nobody stubbed would reach Vitest's own dev
 * server, and one still open as the tests end stops the whole run with an unhandled error that
 * names no test. So it fails here instead, in the test that sent it, saying what it asked for.
 * Stub it with `vi.stubGlobal('fetch', …)` or `vi.stubGlobal('EventSource', FakeEventSource)`.
 */
const sent: string[] = [];

window.fetch = (input) => {
	const url = input instanceof Request ? input.url : String(input);
	sent.push(`fetch ${url}`);
	return Promise.reject(new TypeError(`No stub answers ${url}`));
};

/** Never opens: enough for the page to carry on until the test is told. */
window.EventSource = class extends EventSource {
	constructor(url: string | URL) {
		super('data:text/event-stream,');
		this.close();
		sent.push(`EventSource ${String(url)}`);
	}
};

afterEach(() => {
	const unanswered = sent.splice(0);
	if (unanswered.length > 0) {
		throw new Error(`Sent to a real server, so stub it: ${unanswered.join(', ')}`);
	}
});

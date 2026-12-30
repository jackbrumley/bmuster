import { afterEach, describe, expect, it } from 'vitest';
import { liveEventSchema, LIVE_EVENT } from '#lib/schemas/commands/approvals.ts';
import { runCommandInput } from '#lib/schemas/mcp/tools.ts';
import { disconnectAgents, setUpAssistantRuns } from '#tests/helpers/assistant-runs.ts';
import { denyRun } from '../commands/assistant-runs.ts';
import { approvalsNav } from '../commands/approvers.ts';
import { runCommandTool } from '../mcp/command-tools.ts';
import { liveStream, publishLive } from './live-events.ts';

afterEach(disconnectAgents);

/** Reads a live stream's events as they come, parsed. */
function listen(stream: ReadableStream<Uint8Array>) {
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	const events: unknown[] = [];
	let buffer = '';
	const pump = async (): Promise<void> => {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) return;
			buffer += decoder.decode(value);
			const blocks = buffer.split('\n\n');
			buffer = blocks.pop() ?? '';
			for (const block of blocks) {
				const data = block.split('\n').find((line) => line.startsWith('data: '));
				if (block.includes(`event: ${LIVE_EVENT}`) && data !== undefined) {
					events.push(liveEventSchema.parse(JSON.parse(data.slice('data: '.length))));
				}
			}
		}
	};
	void pump();
	return {
		events,
		stop: () => {
			void reader.cancel();
		}
	};
}

const settle = () =>
	new Promise((resolve) => {
		setTimeout(resolve, 20);
	});

describe('the live channel (SPEC-MCP M26, SPEC-LIVE)', () => {
	it('M26: whoever may decide a request sees it, and nobody else; decided, it is gone', async () => {
		const { database, people, consoleAs, assistantOf, tools } = await setUpAssistantRuns();
		expect(approvalsNav(database, people.pat)).toEqual({ kind: 'shown', pending: 0, newest: null });
		const pat = await assistantOf('pat');
		const asked = await runCommandTool(
			tools(pat),
			runCommandInput.parse({
				machines: ['mint'],
				shell: 'bash',
				command: 'uptime',
				reason: 'Load'
			})
		);
		const runId = asked.kind === 'ok' ? asked.output.runId : '';
		expect(approvalsNav(database, people.pat)).toMatchObject({
			kind: 'shown',
			pending: 1,
			newest: { runId, machineNames: ['mint'], firstLine: 'uptime', assistant: 'Claude Code' }
		});
		// Kim may ask but holds Run commands nowhere: she cannot approve, so no Approvals.
		expect(approvalsNav(database, people.kim)).toEqual({ kind: 'hidden' });
		denyRun(consoleAs('pat'), runId, '');
		expect(approvalsNav(database, people.pat)).toEqual({ kind: 'shown', pending: 0, newest: null });
	});

	it('LV2: a console is told as soon as it listens, and every time after; one that fails is alone', async () => {
		const { database, consoleAs, clock } = await setUpAssistantRuns();
		const broken = listen(
			liveStream(database, consoleAs('kim').sessionToken, () => {
				throw new Error('disk full');
			})
		);
		const tab = listen(liveStream(database, consoleAs('pat').sessionToken, () => clock.now));
		await settle();
		// What changed between the page's load and now would be missed otherwise.
		expect(tab.events).toEqual([{ kind: 'changed' }]);
		publishLive();
		await settle();
		expect(tab.events).toHaveLength(2);
		tab.stop();
		broken.stop();
	});
});

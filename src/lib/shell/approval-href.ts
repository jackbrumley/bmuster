import { resolve } from '$app/paths';
import type { ResolvedPathname } from '$app/types';
import type { ApprovalSummary } from '#lib/domain/commands/assistant-runs.ts';

/** Where a request is read and decided: the one answer for the list and the notice. */
export function approvalHref(request: ApprovalSummary): ResolvedPathname {
	switch (request.kind) {
		case 'command':
			return resolve('/(console)/commands/[id=uuid]', { id: request.runId });
		case 'clean-up':
			return resolve('/(console)/approvals/clean-ups/[id=uuid]', { id: request.requestId });
		case 'file-action':
			return resolve('/(console)/approvals/file-actions/[id=uuid]', { id: request.requestId });
	}
}

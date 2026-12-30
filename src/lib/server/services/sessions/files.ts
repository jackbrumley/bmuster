import type { z } from 'zod';
import type { FileErrorCode } from '#lib/domain/files/files.ts';
import { joinPath, pathFlavour, UPLOAD_CHUNK_BYTES } from '#lib/domain/files/files.ts';
import type { OsFamily } from '#lib/domain/machines/machine.ts';
import { maxUploadBytes } from '#lib/domain/settings/settings-definitions.ts';
import type { ConsoleUser } from '#lib/domain/users/user.ts';
import type { AuditKind } from '#lib/domain/activity/activity.ts';
import {
	deleteReplySchema,
	emptyReplySchema,
	listingReplySchema,
	partReplySchema,
	pathReplySchema,
	rootsReplySchema,
	uploadEndReplySchema
} from '#lib/schemas/files/files.ts';
import type { AppDatabase } from '../../database/connection.ts';
import type { Grant } from '#lib/domain/access/access.ts';
import { asksFirstMessage, permissionsFor, useOf } from '../access/access.ts';
import { isAgentConnected } from '../agents/live-agents.ts';
import { unreachableMessage } from '../agents/presence.ts';
import { recordAudit } from '../audit/audit.ts';
import { openingRefusal, type RecheckRefused } from '../auth/recheck.ts';
import { hashSessionToken } from '../auth/sessions.ts';
import { activeMachineBasics } from '../machines/machine-views.ts';
import { fileActionRefusal, type FileStep } from '../risk/held-files.ts';
import { getSetting } from '../settings/settings.ts';
import type { AgentAnswer, FilesChannel, FilesChannels, FilesOp } from './files-channel.ts';
import type { Relay } from './relay.ts';
import { localSessionOpener } from './local-session.ts';

/**
 * File actions (SPEC-FILES). Every request checks `view` and `files`
 * through the access service (F1: on every request, not only when the
 * session opened), then runs on the person's files session with the
 * machine. Changes are audited (F8); listing is not.
 */

/**
 * Where the request comes from. A person's browser proves who is there before a files session
 * opens for it (SPEC-RECHECK A2); what AI assistants do has its own approvals (A7).
 */
type FilesCaller = { kind: 'console'; sessionToken: string } | { kind: 'assistant' };

export type FilesContext = {
	database: AppDatabase;
	relay: Relay;
	channels: FilesChannels;
	secretsKey: Buffer;
	user: ConsoleUser;
	caller: FilesCaller;
	machineId: string;
	ip: string;
	now: number;
};

export type FilesRefusal = { kind: 'refused'; status: number; message: string } | RecheckRefused;
export type FilesOutcome<T> = { kind: 'ok'; value: T } | FilesRefusal;

/** How long the agent has to answer, by how much work the request is. */
export const ANSWER_MS = {
	quick: 30_000,
	chunk: 120_000,
	/** Deleting a big folder, or hashing a 10 GB upload. */
	slow: 15 * 60_000
} as const;

/** A step that comes once and does the whole thing. */
const ONCE = { exactly: '', records: true, uses: true } as const;

function refused(status: number, message: string): FilesRefusal {
	return { kind: 'refused', status, message };
}

/** The HTTP status for an agent's refusal. */
function statusFor(code: FileErrorCode): number {
	switch (code) {
		case 'invalid':
			return 400;
		case 'not-found':
			return 404;
		case 'exists':
		case 'not-empty':
			return 409;
		// The upload's client asks again where to carry on.
		case 'offset':
			return 412;
		case 'denied':
			return 403;
		case 'no-space':
			return 507;
		case 'mismatch':
			return 422;
		case 'busy':
			return 503;
		case 'io':
			return 502;
	}
}

/** The agent's answer, its result read with `schema`. */
export function outcomeOf<T>(answer: AgentAnswer, schema: z.ZodType<T>): FilesOutcome<T> {
	if (answer.kind === 'error') {
		return refused(statusFor(answer.code), answer.message);
	}
	const parsed = schema.safeParse(answer.result);
	return parsed.success
		? { kind: 'ok', value: parsed.data }
		: refused(502, 'The machine sent a reply this server does not understand.');
}

/** What the files service needs of the machine. */
export type FilesMachine = { id: string; name: string; osFamily: OsFamily };

type Allowed = { machine: FilesMachine; grants: Grant[] };

/** F1: who may use Files on this machine, checked on every request. */
function allowed(context: FilesContext): FilesOutcome<Allowed> {
	const { database, user, machineId } = context;
	const grants = permissionsFor(database, user, machineId);
	const basics = activeMachineBasics(database, machineId);
	if (basics === undefined || !grants.some((grant) => grant.permission === 'view')) {
		return refused(404, 'No machine with this id.');
	}
	switch (useOf(grants, ['files'])) {
		case 'missing':
			return refused(403, "You don't have permission to use files on this machine.");
		case 'asks-first':
			return refused(409, asksFirstMessage('this machine'));
		case 'allowed':
			break;
	}
	if (!isAgentConnected(machineId)) {
		// 503, not 409 as for terminals: an upload waits for the machine to come back.
		return refused(503, unreachableMessage(database, machineId, Date.now()));
	}
	return { kind: 'ok', value: { machine: { id: machineId, ...basics }, grants } };
}

/**
 * Whose files session it is: each browser session has its own, so one that has not proved who is
 * there cannot ride on a session that another browser, or an AI assistant, opened.
 */
function ownerOf(context: FilesContext): string {
	switch (context.caller.kind) {
		case 'console':
			return `${context.user.id}/${hashSessionToken(context.caller.sessionToken)}`;
		case 'assistant':
			return `${context.user.id}/assistant`;
	}
}

/** The caller's files session with the machine, opened with a signed ticket if there is none. */
function channelFor(context: FilesContext, access: Allowed): FilesOutcome<FilesChannel> {
	const owner = ownerOf(context);
	// Asked once, as the session opens: never of each request on it.
	if (context.caller.kind === 'console' && !context.channels.has(owner, context.machineId)) {
		const stale = openingRefusal(
			context.database,
			{ user: context.user, sessionToken: context.caller.sessionToken },
			context.now
		);
		if (stale !== undefined) {
			return stale;
		}
	}
	const found = context.channels.get(
		owner,
		context.machineId,
		localSessionOpener(context, {
			machineName: access.machine.name,
			permissions: access.grants.map((grant) => grant.permission),
			purpose: { kind: 'files' },
			kind: { kind: 'files' }
		})
	);
	return found.kind === 'channel'
		? { kind: 'ok', value: found.channel }
		: refused(found.status, found.message);
}

/** Checks access, finds the session, and runs `work` on it. */
export async function withChannel<T>(
	context: FilesContext,
	work: (channel: FilesChannel, machine: FilesMachine) => Promise<FilesOutcome<T>>
): Promise<FilesOutcome<T>> {
	const access = allowed(context);
	if (access.kind !== 'ok') {
		return access;
	}
	const channel = channelFor(context, access.value);
	if (channel.kind !== 'ok') {
		return channel;
	}
	return work(channel.value, access.value.machine);
}

const pathIn = (machine: FilesMachine, dir: string, name: string): string =>
	joinPath(pathFlavour(machine.osFamily), dir, name);

/**
 * `withChannel`, once no risky-action rule holds the step (SPEC-RISKY-ACTIONS RA5). The access
 * checks come first, so a rule tells nobody anything about a machine they may not use.
 */
export async function withCheckedChannel<T>(
	context: FilesContext,
	stepFor: (machine: FilesMachine) => FileStep,
	work: (channel: FilesChannel, machine: FilesMachine) => Promise<FilesOutcome<T>>
): Promise<FilesOutcome<T>> {
	return withChannel(context, async (channel, machine) => {
		const { database, user, ip, now } = context;
		const held = fileActionRefusal({ database, user, machine, ip, now }, stepFor(machine));
		return held === undefined ? work(channel, machine) : refused(409, held);
	});
}

function uploadStep(
	machine: FilesMachine,
	request: { dir: string; name: string; size: number; replace: boolean },
	when: Pick<FileStep, 'records' | 'uses'>
): FileStep {
	const path = pathIn(machine, request.dir, request.name);
	return {
		action: 'upload',
		paths: [path],
		description: `Upload ${path} (${String(request.size)} bytes)${request.replace ? ' over the file that is there' : ''}. BMuster does not look at what is in it.`,
		exactly: `${String(request.size)} ${request.replace ? 'replace' : 'new'}`,
		...when
	};
}

async function ask<T>(
	context: FilesContext,
	op: FilesOp,
	timeoutMs: number,
	schema: z.ZodType<T>
): Promise<FilesOutcome<T>> {
	return withChannel(context, async (channel) =>
		outcomeOf(await channel.ask(op, timeoutMs), schema)
	);
}

export function auditFiles(
	context: FilesContext,
	machine: FilesMachine,
	kind: AuditKind,
	detail: Record<string, string>
): void {
	recordAudit(
		context.database,
		{
			actor: { kind: 'user', userId: context.user.id },
			kind,
			target: machine.name,
			machineId: machine.id,
			detail
		},
		Date.now()
	);
}

export function listRoots(context: FilesContext) {
	return ask(context, { op: 'roots' }, ANSWER_MS.quick, rootsReplySchema);
}

export function listFolder(context: FilesContext, path: string) {
	return ask(context, { op: 'list', path }, ANSWER_MS.quick, listingReplySchema);
}

export function newFolder(context: FilesContext, dir: string, name: string) {
	const step = (machine: FilesMachine): FileStep => {
		const path = pathIn(machine, dir, name);
		return { action: 'new-folder', paths: [path], description: `Make the folder ${path}`, ...ONCE };
	};
	return withCheckedChannel(context, step, async (channel, machine) => {
		const made = outcomeOf(
			await channel.ask({ op: 'mkdir', dir, name }, ANSWER_MS.quick),
			pathReplySchema
		);
		if (made.kind === 'ok') {
			auditFiles(context, machine, 'folder-created', { path: made.value.path });
		}
		return made;
	});
}

export function renameEntry(context: FilesContext, dir: string, from: string, to: string) {
	const step = (machine: FilesMachine): FileStep => {
		const paths = [pathIn(machine, dir, from), pathIn(machine, dir, to)];
		return { action: 'rename', paths, description: `Rename ${paths.join(' to ')}`, ...ONCE };
	};
	return withCheckedChannel(context, step, async (channel, machine) => {
		const renamed = outcomeOf(
			await channel.ask({ op: 'rename', dir, from, to }, ANSWER_MS.quick),
			pathReplySchema
		);
		if (renamed.kind === 'ok') {
			auditFiles(context, machine, 'file-renamed', { folder: dir, from, to });
		}
		return renamed;
	});
}

/** "a, b, c and 4 more": the audit names at most 20. */
function namesText(names: readonly string[]): string {
	const shown = names.slice(0, 20).join(', ');
	return names.length > 20 ? `${shown} and ${names.length - 20} more` : shown;
}

export function deleteEntries(
	context: FilesContext,
	dir: string,
	names: string[],
	recursive: boolean
) {
	const step = (machine: FilesMachine): FileStep => ({
		action: 'delete',
		paths: names.map((name) => pathIn(machine, dir, name)),
		description: `Delete from ${dir}: ${names.join(', ')}`,
		...ONCE,
		exactly: String(recursive)
	});
	return withCheckedChannel(context, step, async (channel, machine) => {
		const deleted = outcomeOf(
			await channel.ask({ op: 'delete', dir, names, recursive }, ANSWER_MS.slow),
			deleteReplySchema
		);
		if (deleted.kind === 'ok' && deleted.value.removed.length > 0) {
			auditFiles(context, machine, 'files-deleted', {
				folder: dir,
				names: namesText(deleted.value.removed),
				count: String(deleted.value.removed.length),
				items: String(deleted.value.items),
				...(deleted.value.failed.length > 0
					? { 'not deleted': String(deleted.value.failed.length) }
					: {})
			});
		}
		return deleted;
	});
}

/** F6: starts or resumes an upload, within the size the setting allows. */
export async function beginUpload(
	context: FilesContext,
	request: { dir: string; name: string; size: number; replace: boolean }
) {
	const limit = getSetting(context.database, 'maxUploadGb');
	if (request.size > maxUploadBytes(limit)) {
		return refused(
			413,
			`Files bigger than ${limit} GB cannot be uploaded. An admin can change this in Settings.`
		);
	}
	return withCheckedChannel(
		context,
		(machine) => uploadStep(machine, request, { records: true, uses: false }),
		async (channel) =>
			outcomeOf(
				await channel.ask({ op: 'write-begin', ...request }, ANSWER_MS.quick),
				partReplySchema
			)
	);
}

export async function uploadChunk(
	context: FilesContext,
	target: { dir: string; name: string; offset: number },
	data: Uint8Array
) {
	if (data.byteLength === 0 || data.byteLength > UPLOAD_CHUNK_BYTES) {
		return refused(413, 'An upload piece must hold between 1 byte and 8 MB.');
	}
	return withChannel(context, async (channel) =>
		outcomeOf(
			await channel.chunk({ op: 'write-chunk', ...target }, data, ANSWER_MS.chunk),
			partReplySchema
		)
	);
}

export function endUpload(
	context: FilesContext,
	request: { dir: string; name: string; size: number; replace: boolean; sha256: string }
) {
	const { dir, name, size, sha256 } = request;
	// This step puts the file in place, so it is checked again: the start could have been left out.
	const step = (machine: FilesMachine) =>
		uploadStep(machine, request, { records: false, uses: true });
	return withCheckedChannel(context, step, async (channel, machine) => {
		const written = outcomeOf(
			await channel.ask({ op: 'write-end', dir, name, size, sha256 }, ANSWER_MS.slow),
			uploadEndReplySchema
		);
		if (written.kind === 'ok') {
			auditFiles(context, machine, 'file-uploaded', {
				path: written.value.path,
				size: String(written.value.size),
				'sha-256': written.value.sha256
			});
		}
		return written;
	});
}

export function cancelUpload(context: FilesContext, request: { dir: string; name: string }) {
	return ask(context, { op: 'write-cancel', ...request }, ANSWER_MS.quick, emptyReplySchema);
}

import type { z } from 'zod';
import { resolve as path } from '$app/paths';
import type { RecheckNeeded } from '#lib/domain/auth/sign-in-check.ts';
import {
	recheckRefusalSchema,
	recheckReplySchema,
	type RecheckRequest
} from '#lib/schemas/auth/recheck.ts';
import { askWhoIsThere } from '#lib/ui/confirm-action.svelte.ts';

/**
 * The one way browser code talks to the server (AGENTS.md §6): JSON in, a
 * zod-checked reply out, and failures as a result rather than a throw.
 * `status` is the HTTP status of a refusal, or 0 when the server could not
 * be reached (worth trying again).
 *
 * When the server first wants to know who is there (SPEC-RECHECK A5), this asks the person in the
 * shared dialog and sends the same request again, so every page has it and none does it itself.
 * Cancelling gives the page the refusal, as if nobody had asked.
 */
export type ApiResult<T> = { ok: true; data: T } | { ok: false; message: string; status: number };

const UNREACHABLE = 'Could not reach the server. Check your connection.';

type ApiRequest<Reply> = {
	method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
	url: string;
	body: unknown;
	reply: z.ZodType<Reply>;
	signal?: AbortSignal;
};

export function apiRequest<Reply>(options: ApiRequest<Reply>): Promise<ApiResult<Reply>> {
	return provingWho((recheck) =>
		sendRequest(
			recheck === undefined ? options : { ...options, body: { ...fieldsOf(options.body), recheck } }
		)
	);
}

/** A request's own fields, to send its answer beside them. */
function fieldsOf(body: unknown): object {
	return typeof body === 'object' && body !== null ? body : {};
}

/** One try's outcome: the result for the page, or that the server wants to know who is there. */
type Sent<Reply> =
	| { kind: 'result'; result: ApiResult<Reply> }
	| { kind: 'recheck'; needed: RecheckNeeded; message: string };

async function provingWho<Reply>(
	send: (recheck: RecheckRequest | undefined) => Promise<Sent<Reply>>
): Promise<ApiResult<Reply>> {
	let sent = await send(undefined);
	let reason: string | undefined;
	while (sent.kind === 'recheck') {
		const { needed, message } = sent;
		const refused = { ok: false, message, status: 403 } as const;
		if (needed.ask === 'sign-in-again') {
			return refused;
		}
		if (needed.answer === 'first') {
			// Proved, and still refused: say so rather than ask for ever.
			if (reason !== undefined) {
				return refused;
			}
			const proved = await proveFirst(needed.ask, message);
			if (!proved.ok) {
				return proved;
			}
			reason = message;
			sent = await send(undefined);
			continue;
		}
		const answer = await askWhoIsThere({
			ask: needed.ask,
			message: reason ?? message,
			error: reason === undefined ? undefined : message
		});
		if (answer.kind === 'no') {
			return refused;
		}
		reason ??= message;
		sent = await send(answer.recheck);
	}
	return sent.result;
}

type Proved = { ok: true } | { ok: false; message: string; status: number };

/** The question being asked before something opens; a page opening several things asks once. */
let proving: Promise<Proved> | undefined;

function proveFirst(ask: 'password' | 'code', reason: string): Promise<Proved> {
	proving ??= askThenProve(ask, reason).finally(() => {
		proving = undefined;
	});
	return proving;
}

async function askThenProve(ask: 'password' | 'code', reason: string): Promise<Proved> {
	let error: string | undefined;
	for (;;) {
		const answer = await askWhoIsThere({ ask, message: reason, error });
		if (answer.kind === 'no') {
			return { ok: false, message: reason, status: 403 };
		}
		const sent = await sendRequest({
			method: 'POST',
			url: path('/api/account/recheck'),
			body: { recheck: answer.recheck },
			reply: recheckReplySchema
		});
		if (sent.kind === 'result') {
			return sent.result.ok ? { ok: true } : sent.result;
		}
		error = sent.message;
	}
}

async function sendRequest<Reply>(options: ApiRequest<Reply>): Promise<Sent<Reply>> {
	let response: Response;
	try {
		const request: RequestInit = {
			method: options.method,
			headers: options.body === undefined ? {} : { 'content-type': 'application/json' },
			body: options.body === undefined ? null : JSON.stringify(options.body)
		};
		if (options.signal !== undefined) request.signal = options.signal;
		response = await fetch(options.url, request);
	} catch {
		return { kind: 'result', result: { ok: false, message: UNREACHABLE, status: 0 } };
	}
	const json: unknown = await response.json().catch(() => undefined);
	return sentOf(response.status, json, options.reply);
}

/**
 * Sends raw bytes with `PUT` (an upload piece), reporting progress as it
 * goes; `signal` stops it. XMLHttpRequest, because fetch reports no upload
 * progress.
 */
type ApiUpload<Reply> = {
	url: string;
	body: Blob;
	reply: z.ZodType<Reply>;
	onProgress: (sentBytes: number) => void;
	signal: AbortSignal;
};

export function apiUpload<Reply>(options: ApiUpload<Reply>): Promise<ApiResult<Reply>> {
	return provingWho(() => sendUpload(options));
}

function sendUpload<Reply>(options: ApiUpload<Reply>): Promise<Sent<Reply>> {
	const failed = (message: string): Sent<Reply> => ({
		kind: 'result',
		result: { ok: false, message, status: 0 }
	});
	return new Promise((resolve) => {
		const request = new XMLHttpRequest();
		request.open('PUT', options.url);
		request.setRequestHeader('content-type', 'application/octet-stream');
		request.upload.addEventListener('progress', (event) => {
			options.onProgress(event.loaded);
		});
		request.addEventListener('load', () => {
			let json: unknown;
			try {
				json = JSON.parse(request.responseText);
			} catch {
				json = undefined;
			}
			resolve(sentOf(request.status, json, options.reply));
		});
		request.addEventListener('error', () => {
			resolve(failed(UNREACHABLE));
		});
		request.addEventListener('abort', () => {
			resolve(failed('Stopped.'));
		});
		if (options.signal.aborted) {
			resolve(failed('Stopped.'));
			return;
		}
		options.signal.addEventListener('abort', () => {
			request.abort();
		});
		request.send(options.body);
	});
}

/**
 * Listens to a server-sent event stream (EventSource): each `event` is parsed
 * with its zod contract (anything else is ignored). The browser reconnects a
 * dropped stream by itself; `onOpen` says when it is there, and whether it was
 * there before, since events sent in a break were missed. `onFailure` runs when the stream cannot be had
 * at all (no EventSource, or a refusal such as a signed-out session), so the
 * caller can fall back to polling. Returns the stop.
 */
export function apiEvents<Event>(options: {
	url: string;
	event: string;
	reply: z.ZodType<Event>;
	onEvent: (event: Event) => void;
	onOpen: (again: boolean) => void;
	onFailure: () => void;
}): () => void {
	if (typeof EventSource === 'undefined') {
		options.onFailure();
		return () => undefined;
	}
	const source = new EventSource(options.url);
	let opened = false;
	source.addEventListener('open', () => {
		options.onOpen(opened);
		opened = true;
	});
	source.addEventListener(options.event, (message) => {
		let json: unknown;
		try {
			json = JSON.parse(String(message.data));
		} catch {
			return;
		}
		const parsed = options.reply.safeParse(json);
		if (parsed.success) {
			options.onEvent(parsed.data);
		}
	});
	source.addEventListener('error', () => {
		if (source.readyState === EventSource.CLOSED) {
			options.onFailure();
		}
	});
	return () => {
		source.close();
	};
}

function sentOf<Reply>(status: number, json: unknown, reply: z.ZodType<Reply>): Sent<Reply> {
	const refusal = recheckRefusalSchema.safeParse(json);
	return status === 403 && refusal.success
		? { kind: 'recheck', needed: refusal.data.recheck, message: refusal.data.message }
		: { kind: 'result', result: resultOf(status, json, reply) };
}

function resultOf<Reply>(status: number, json: unknown, reply: z.ZodType<Reply>): ApiResult<Reply> {
	if (status < 200 || status > 299) {
		return { ok: false, message: messageFrom(json) ?? `The server said ${status}.`, status };
	}
	const parsed = reply.safeParse(json);
	if (!parsed.success) {
		return { ok: false, message: 'The server sent a reply this page does not understand.', status };
	}
	return { ok: true, data: parsed.data };
}

function messageFrom(json: unknown): string | undefined {
	if (
		typeof json === 'object' &&
		json !== null &&
		'message' in json &&
		typeof json.message === 'string'
	) {
		return json.message;
	}
	return undefined;
}

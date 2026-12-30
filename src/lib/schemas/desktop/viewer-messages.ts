/**
 * What a desktop viewer may send (SPEC-DESKTOP 5.1), checked by the relay before the agent sees it
 * (SPEC-ADMIN-SAFETY part 14). The console sends exactly these; the agent checks them again.
 */
import { z } from 'zod';
import {
	AUTO_LEVELS,
	DESKTOP_FRAME_RATES,
	DESKTOP_QUALITIES,
	DESKTOP_SCALES,
	MAX_CLIPBOARD_BYTES,
	type ViewerMessage
} from '#lib/domain/desktop/messages.ts';

const generation = z.int().min(0).max(0xffff_ffff);
/** A key's name, such as `ControlLeft`. */
const keyName = z.string().max(64);
/** Characters, so never more than the clipboard's bytes; the agent counts those. */
const text = z.string().max(MAX_CLIPBOARD_BYTES);
const size = z.number().min(0).max(100_000);

const watching = [
	z.object({
		type: z.literal('hello'),
		codecs: z.array(z.enum(['h264', 'jpeg', 'webp'])).max(3),
		detailTiles: z.literal(true),
		viewport: z.object({ width: size, height: size, pixelRatio: z.number().min(0).max(100) })
	}),
	z.object({
		type: z.literal('detail-view'),
		generation,
		region: z
			.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
			.nullable(),
		zoom: z.number()
	}),
	z.object({ type: z.literal('keyframe') }),
	z.object({ type: z.literal('ask-approval') }),
	z.object({ type: z.literal('ack'), seq: z.int().min(0) }),
	z.object({ type: z.literal('select-display'), display: z.string().max(1024) }),
	z.object({
		type: z.literal('settings'),
		quality: z.enum(DESKTOP_QUALITIES),
		scale: z.literal(DESKTOP_SCALES),
		maxFps: z.literal(DESKTOP_FRAME_RATES),
		autoStart: z.enum(AUTO_LEVELS)
	}),
	z.object({ type: z.literal('disconnect') })
] as const;

const controlling = [
	z.object({
		type: z.literal('pointer'),
		x: z.number(),
		y: z.number(),
		buttons: z.int().min(0).max(255)
	}),
	z.object({
		type: z.literal('wheel'),
		dx: z.number(),
		dy: z.number(),
		mode: z.enum(['pixel', 'line'])
	}),
	z.object({
		type: z.literal('key'),
		code: keyName,
		key: keyName,
		down: z.boolean(),
		altGr: z.boolean()
	}),
	z.object({ type: z.literal('text'), text }),
	z.object({
		type: z.literal('special'),
		name: z.enum(['ctrl-alt-del', 'win', 'alt-tab', 'print-screen'])
	}),
	z.object({ type: z.literal('release-all') }),
	z.object({ type: z.literal('clipboard-push'), text }),
	z.object({ type: z.literal('clipboard-pull') }),
	z.object({ type: z.literal('clipboard-share'), on: z.boolean() }),
	z.object({ type: z.literal('clipboard-sync'), text })
] as const;

/** Everything, for a session that may control the machine. */
export const controlMessageSchema: z.ZodType<ViewerMessage> = z.discriminatedUnion('type', [
	...watching,
	...controlling
]);

/** What a session that only watches may send: nothing that types, clicks, copies or pastes. */
export const watchMessageSchema: z.ZodType<ViewerMessage> = z.discriminatedUnion('type', watching);

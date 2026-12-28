import type { DesktopSession } from './desktop-session.svelte.ts';
import { attachPasteShortcut } from './paste-shortcut.ts';
import { attachScreenInput, type ScreenInput, type ScreenInputHost } from './screen-input.ts';

/**
 * Everything the viewer types, points and pastes on the stage goes to the session: the screen
 * input (mouse, keys, fingers) and the Ctrl+V paste shortcut (SPEC-DESKTOP 21.12). Shared by the
 * desktop tab, its pop-out window and a share link's guest page.
 */
export function attachStageInput(
	surface: HTMLElement,
	session: DesktopSession,
	host: Pick<ScreenInputHost, 'geometry' | 'touchMode' | 'zoom' | 'readZoom' | 'canPan' | 'cursor'>
): ScreenInput {
	const send = (message: Parameters<DesktopSession['input']>[0]) => {
		session.input(message);
	};
	const controlling = () => session.controlling;
	const input = attachScreenInput(surface, { ...host, send, controlling });
	const detachPaste = attachPasteShortcut(surface, {
		clipboard: session.clipboard,
		send,
		controlling
	});
	return {
		detach: () => {
			detachPaste();
			input.detach();
		},
		recentre: input.recentre
	};
}

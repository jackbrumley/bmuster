/**
 * Modal dialogs that stay above full screen (SPEC-RECHECK RC8 to RC10). The browser draws what
 * was opened last on top, so an element entering full screen covers a dialog that is already
 * open, while the dialog still holds all input: the page looks stuck. Showing the dialogs again
 * puts them back on top.
 */

/** The open dialogs, lowest first. */
const shown: HTMLDialogElement[] = [];

function lift(): void {
	if (document.fullscreenElement === null) {
		return; // Leaving full screen covers nothing.
	}
	const focused = document.activeElement;
	for (const dialog of shown) {
		dialog.close();
		dialog.showModal();
	}
	// showModal() moves the focus to the dialog's first control.
	if (focused instanceof HTMLElement && shown.some((dialog) => dialog.contains(focused))) {
		focused.focus();
	}
}

/** Opens a modal dialog and keeps it on top until the returned function closes it. */
export function showOnTop(dialog: HTMLDialogElement): () => void {
	if (shown.length === 0) {
		document.addEventListener('fullscreenchange', lift);
	}
	shown.push(dialog);
	dialog.showModal();
	return () => {
		shown.splice(shown.indexOf(dialog), 1);
		if (shown.length === 0) {
			document.removeEventListener('fullscreenchange', lift);
		}
		dialog.close();
	};
}

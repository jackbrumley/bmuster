/**
 * The line someone is typing at a terminal (SPEC-RISKY-ACTIONS "The terminal"): put together from
 * the keys, and read from the screen when Enter is pressed, which also covers history and Tab.
 * Best effort: full-screen programs and scripts get past it. It keeps the current line only, in
 * memory, and hands it out once. Browser-safe.
 */
const MAX_LINE = 8_000;
/** Rows of the screen kept: more than any terminal has, so a flood cannot fill the memory. */
const MAX_ROWS = 300;
/** Lines taken from one piece of input: a longer paste is not somebody typing. */
const MAX_LINES_AT_ONCE = 50;
/** Characters looked at in one piece of input, for the same reason. */
const MAX_LOOKED_AT = 16_000;

const ESC = '\u001b';
const BELL = '\u0007';
/** The longest title or other string an escape sequence carries. */
const MAX_ESCAPE = 2_000;
/** After the escape character: `[`, numbers and the letter that says what to do. */
const CONTROL_SEQUENCE = /^\[([\d;?]*)[ -/]*([@-~])/u;
/** After the escape character: one or two characters. */
const SHORT_SEQUENCE = /^(?:[()]\w|[^[\]PX^_()])/u;

type Escape = { length: number; parameters: string; final: string };

/** The escape sequence `text` starts with; undefined when it is not all there. */
function escapeAt(text: string): Escape | undefined {
	const rest = text.slice(1, MAX_ESCAPE + 3);
	const sequence = CONTROL_SEQUENCE.exec(rest);
	if (sequence !== null) {
		const [whole, parameters = '', final = ''] = sequence;
		return { length: 1 + whole.length, parameters, final };
	}
	const short = SHORT_SEQUENCE.exec(rest);
	if (short !== null) {
		return { length: 1 + short[0].length, parameters: '', final: '' };
	}
	if (!/^[\]PX^_]/u.test(rest)) {
		return undefined;
	}
	// Its own end (escape, backslash), the bell for a title, or the next escape character, which
	// cuts it short.
	const escape = rest.indexOf(ESC);
	const bell = rest.startsWith(']') ? rest.indexOf(BELL) : -1;
	if (bell !== -1 && (escape === -1 || bell < escape)) {
		return { length: 2 + bell, parameters: '', final: '' };
	}
	// An escape character at the very end may be the first half of an end still to come.
	if (escape === -1 || escape + 1 === rest.length) {
		return undefined;
	}
	const own = rest[escape + 1] === '\\';
	return { length: 1 + escape + (own ? 2 : 0), parameters: '', final: '' };
}

/** A sequence's number: 1 when it gives none. */
function countOf(parameter: string): number {
	const count = Number(parameter);
	return count >= 1 ? Math.min(count, MAX_LINE) : 1;
}

export function createLineWatch() {
	const keys = new TextDecoder();
	const output = new TextDecoder();
	let typedLine = '';
	let unfinished = '';
	let rows = new Map<number, string>();
	let row = 0;
	let column = 0;

	function put(text: string): void {
		const line = (rows.get(row) ?? '').padEnd(column);
		rows.set(
			row,
			(line.slice(0, column) + text + line.slice(column + text.length)).slice(0, MAX_LINE)
		);
		column = Math.min(column + text.length, MAX_LINE);
	}

	function moveTo(newRow: number): void {
		if (newRow !== row) {
			row = newRow;
			rows.set(row, '');
		}
		if (rows.size > MAX_ROWS) {
			rows = new Map([[row, rows.get(row) ?? '']]);
		}
	}

	/** The cursor and erase sequences shells use while a line is edited. */
	function control(parameters: string, final: string): void {
		const [first = '', second = ''] = parameters.split(';');
		const count = countOf(first);
		const line = rows.get(row) ?? '';
		switch (final) {
			case 'C':
				column = Math.min(column + count, MAX_LINE);
				break;
			case 'D':
				column = Math.max(0, column - count);
				break;
			case 'G':
				column = count - 1;
				break;
			case 'H':
			case 'f':
				moveTo(count);
				column = countOf(second) - 1;
				break;
			case 'K':
				rows.set(row, first === '' || first === '0' ? line.slice(0, column) : '');
				break;
			case 'P':
				rows.set(row, line.slice(0, column) + line.slice(column + count));
				break;
			case 'X':
				rows.set(
					row,
					line.slice(0, column) +
						' '.repeat(Math.min(count, line.length)) +
						line.slice(column + count)
				);
				break;
			case '@':
				rows.set(
					row,
					(line.slice(0, column) + ' '.repeat(count) + line.slice(column)).slice(0, MAX_LINE)
				);
				break;
			case 'J':
				rows = new Map([[row, first === '' || first === '0' ? line.slice(0, column) : '']]);
				break;
			default:
				// Colours and the like: nothing on the line moves.
				break;
		}
	}

	return {
		/** What the machine sent to the screen. */
		shown(data: Uint8Array): void {
			let text = unfinished + output.decode(data, { stream: true });
			unfinished = '';
			while (text !== '') {
				const plain = /^\P{Cc}+/u.exec(text)?.[0];
				if (plain !== undefined) {
					put(plain);
					text = text.slice(plain.length);
					continue;
				}
				if (text.startsWith(ESC)) {
					const found = escapeAt(text);
					if (found === undefined) {
						// Cut off in the middle: the rest comes with the next piece.
						if (text.length <= MAX_ESCAPE) {
							unfinished = text;
							return;
						}
						text = text.slice(1);
						continue;
					}
					control(found.parameters, found.final);
					text = text.slice(found.length);
					continue;
				}
				switch (text.charAt(0)) {
					case '\n':
						moveTo(row + 1);
						break;
					case '\r':
						column = 0;
						break;
					case '\b':
						column = Math.max(0, column - 1);
						break;
					default:
						break;
				}
				text = text.slice(1);
			}
		},

		/**
		 * What the person typed. Returns the lines each Enter in it sent: as typed and, for the
		 * first one, as the screen shows it.
		 */
		typed(data: Uint8Array): string[] {
			const lines: string[] = [];
			let enters = 0;
			let room = MAX_LOOKED_AT;
			let text = keys.decode(data, { stream: true });
			while (text !== '') {
				if (text.startsWith(ESC)) {
					text = text.slice(escapeAt(text)?.length ?? 1);
					continue;
				}
				const key = String.fromCodePoint(text.codePointAt(0) ?? 0);
				text = text.slice(key.length);
				if (key === '\r' || key === '\n') {
					enters += 1;
					const both = enters === 1 ? [typedLine, rows.get(row) ?? ''] : [typedLine];
					if (enters <= MAX_LINES_AT_ONCE) {
						for (const line of both.filter((each) => each.trim().length > 1)) {
							if (line.length <= room) lines.push(line);
							room -= line.length;
						}
					}
					typedLine = '';
				} else if (key === '\u007f' || key === '\b') {
					typedLine = typedLine.slice(0, -1);
				} else if (key === '\u0003' || key === '\u0015') {
					typedLine = '';
				} else if (key >= ' ' && typedLine.length < MAX_LINE) {
					typedLine += key;
				}
			}
			return lines;
		}
	};
}

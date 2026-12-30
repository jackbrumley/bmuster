import type { Arrival } from '../settings/hosting.ts';

/**
 * The address each machine's agent uses for this server (SPEC-ADMIN-SAFETY part 9): what its live
 * connection asked for. Guidance for admins only: no access decision reads it. Browser-safe.
 */
export type MachineAddress = {
	name: string;
	/** Host name and port, or null until the machine's next live connection. */
	host: string | null;
};

const NAMED = 10;

/** `A, B and C`, or the first ten `and 12 more`. */
function names(machines: readonly MachineAddress[]): string {
	const shown = machines
		.slice(0, NAMED)
		.map((machine) => `${machine.name} (${machine.host ?? ''})`);
	const more = machines.length - shown.length;
	return more > 0 ? `${shown.join(', ')} and ${String(more)} more` : shown.join(', ');
}

/**
 * What turning local network mode on or off may do to machines, by the address they use. An admin
 * who came through a proxy, or is turning the mode on, sees the machines on any other address. One
 * who opened the server directly and turns it off sees those on this address, which stops working.
 */
export function localModeMachineNotes(
	turnOn: boolean,
	arrival: Arrival,
	here: string,
	machines: readonly MachineAddress[]
): string[] {
	const known = machines.filter((machine) => machine.host !== null);
	const thisOneStops = !turnOn && arrival.kind === 'direct';
	const affected = known.filter((machine) => (machine.host === here) === thisOneStops);
	const unknown = machines.length - known.length;
	return [
		...(affected.length === 0
			? []
			: [
					thisOneStops
						? `These machines use this address and lose contact: ${names(affected)}.`
						: `These machines use another address than yours (${here}) and may lose contact: ${names(affected)}.`
				]),
		...(unknown === 0
			? []
			: [
					`BMuster does not know yet which address ${unknown === 1 ? 'one machine uses' : `${String(unknown)} machines use`}. It learns that when they next connect.`
				])
	];
}

/** Which machines a new console address leaves where they are; null when there are none. */
export function consoleAddressNote(
	consoleUrl: string,
	machines: readonly MachineAddress[]
): string | null {
	if (!URL.canParse(consoleUrl)) {
		return null;
	}
	const { host } = new URL(consoleUrl);
	const elsewhere = machines.filter((machine) => machine.host !== null && machine.host !== host);
	return elsewhere.length === 0
		? null
		: `This changes the links in emails, not where machines connect. Keep the old address working for: ${names(elsewhere)}.`;
}

import type { LocalTlsStatus } from './local-tls.ts';

/**
 * How this server is reached, and what a change to that needs elsewhere (SPEC-ADMIN-GUIDANCE).
 * Only guidance for admins: no access decision reads it. Browser-safe.
 */

/** How this admin's own request arrived. */
export type Arrival =
	/** A proxy at `address` passed it on. */
	| { kind: 'proxy'; address: string }
	/** Straight from the browser, at `host`. */
	| { kind: 'direct'; host: string };

/** Commands to run on the server's own machine, for this deployment. */
export type HostCommands = { restart: string; status: string; log: string };

/** What the next restart changes about how BMuster is served. */
export type ServingChange = 'to-http' | 'to-https' | 'new-certificate';

export type Hosting = {
	arrival: Arrival;
	commands: HostCommands;
	/** Null when nothing waits for a restart. */
	waiting: ServingChange | null;
};

export function servingChange(status: LocalTlsStatus): ServingChange | null {
	if (!status.restartNeeded) {
		return null;
	}
	if (!status.on) {
		return 'to-http';
	}
	return status.served.kind === 'pin' ? 'new-certificate' : 'to-https';
}

const NGINX = 'In Nginx Proxy Manager, that is the Scheme of the proxy host.';

/** What to change on the proxy for it to reach BMuster after the restart. */
function proxyStep(address: string, from: 'http' | 'https', to: 'http' | 'https'): string {
	return `You are connected through a proxy at ${address}, which reaches BMuster over ${from}. After the restart, change it to forward with ${to}, to the same address and port. ${NGINX} Until you do, this site shows 502 Bad Gateway and nobody can sign in.`;
}

/** What turning local network mode on or off means for this admin's own way in (AG1). */
export function localModeAdvice(turnOn: boolean, arrival: Arrival): string[] {
	if (turnOn) {
		return arrival.kind === 'proxy' ? [proxyStep(arrival.address, 'http', 'https')] : [];
	}
	return [
		arrival.kind === 'proxy'
			? proxyStep(arrival.address, 'https', 'http')
			: `You opened BMuster directly at ${arrival.host}. After the restart nobody can sign in at that address. Have a reverse proxy with a trusted certificate ready first.`,
		"Machines added with this server's own address may lose contact. They must then be installed again with the new address."
	];
}

/** What a waiting restart does, for the notice on every page (AG2). */
export function waitingChange(change: ServingChange, arrival: Arrival): string {
	const proxy =
		arrival.kind === 'proxy'
			? `Then change the proxy at ${arrival.address} to forward with ${change === 'to-http' ? 'http' : 'https'}.`
			: '';
	switch (change) {
		case 'to-http':
			return `Local network mode is off. After the restart BMuster serves http, for a reverse proxy in front. ${proxy}`.trim();
		case 'to-https':
			return `Local network mode is on. After the restart BMuster serves https with its own certificate. ${proxy}`.trim();
		case 'new-certificate':
			return 'After the restart BMuster serves its new certificate, and browsers warn once more.';
	}
}

const LOOPBACK = /^(?:localhost|127(?:\.\d+){3}|\[::1\])$/;

/** Why the address in the install commands may not work for a machine (AG4); none when it does. */
export function installAddressWarnings(
	origin: string,
	hosting: Hosting,
	status: LocalTlsStatus
): string[] {
	const warnings: string[] = [];
	if (LOOPBACK.test(new URL(origin).hostname)) {
		warnings.push(
			'You opened BMuster at this computer’s own name, so these commands work only on this computer. Open BMuster at the address other machines use, then come back here.'
		);
	}
	if (hosting.arrival.kind === 'proxy' && status.on && status.served.kind === 'pin') {
		warnings.push(
			'You are connected through a proxy while local network mode is on. Machines expect this server’s own certificate and refuse the proxy’s. Open BMuster at the server’s own address, or turn local network mode off.'
		);
	}
	if (hosting.waiting !== null) {
		warnings.push(
			'A restart is waiting and changes how machines reach BMuster. Restart the server before you add machines.'
		);
	}
	return warnings;
}

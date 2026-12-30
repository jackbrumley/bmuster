import type { ServedPin } from '../settings/local-tls.ts';

/**
 * Agent builds the server offers (SPEC-ENROLMENT 6.1, 12), the one-line and
 * manual install commands (SPEC-INSTALL-OPTIONS M1–M4), and the certificate
 * pin they carry in local network mode (L5, L6). Browser-safe.
 */
export const AGENT_TARGETS = [
	'x86_64-unknown-linux-gnu',
	'aarch64-unknown-linux-gnu',
	'x86_64-pc-windows-msvc'
] as const;

export type AgentTarget = (typeof AGENT_TARGETS)[number];

export function isAgentTarget(value: string): value is AgentTarget {
	return AGENT_TARGETS.some((target) => target === value);
}

/** The newest build for one target, as Add machine offers it. */
export type AgentDownload =
	| { kind: 'none'; target: AgentTarget }
	| { kind: 'ready'; target: AgentTarget; version: string; size: number; sha256: string };

/** The builds the one-line command for `os` can install: it picks the processor on the machine. */
function targetsFor(os: 'linux' | 'windows'): readonly AgentTarget[] {
	return os === 'windows'
		? ['x86_64-pc-windows-msvc']
		: ['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu'];
}

/** True when the server has a build the one-line command for `os` can install. */
export function hasBuildFor(os: 'linux' | 'windows', downloads: readonly AgentDownload[]): boolean {
	return downloads.some(
		(download) => download.kind === 'ready' && targetsFor(os).includes(download.target)
	);
}

/** `sha256:<base64>` → the `sha256//<base64>` curl's `--pinnedpubkey` takes. */
function curlPin(pin: string): string {
	return `sha256//${pin.slice('sha256:'.length)}`;
}

/** What the agent runs on; the install script checks it (SPEC-OLDER-WINDOWS OW4). */
export const WINDOWS_NEEDED =
	'64-bit Windows 10 version 1607 or Windows Server 2016, or later. Terminal needs Windows 10 version 1809 or Windows Server 2019';

/**
 * Older Windows PowerShell offers a server only SSL 3 and TLS 1.0, which a proper one refuses. This
 * adds TLS 1.2 (3072) to what the computer allows. Where Windows chooses the versions (the value
 * is 0) it changes nothing, so TLS 1.3 still works.
 */
const ALLOW_TLS_1_2 =
	'if ([Net.ServicePointManager]::SecurityProtocol) { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 }';

function windowsPowerShell(script: string): string {
	return `powershell -NoProfile -Command "${script}"`;
}

/**
 * The one-line install command. In local network mode the download itself is
 * pinned: `--pinnedpubkey` makes curl accept only the server's own key, and
 * `-k` only switches off the certificate authority check that a self-signed
 * certificate can never pass. Without the pin, `-k` would accept anyone; with
 * it, curl still refuses any other key. Windows uses the curl.exe built into
 * Windows 10 and 11 for the same reason (PowerShell's own download cannot pin).
 *
 * The Windows command starts Windows PowerShell itself and holds no double quotes or `$` inside,
 * so it works pasted into Command Prompt or any PowerShell (SPEC-OLDER-WINDOWS).
 */
export function oneLineInstallCommand(
	os: 'linux' | 'windows',
	origin: string,
	code: string,
	pin: ServedPin
): string {
	switch (os) {
		case 'linux':
			return pin.kind === 'pin'
				? `curl -fsSL --pinnedpubkey '${curlPin(pin.pin)}' -k ${origin}/install.sh | sudo sh -s -- --code ${code} --pin-cert ${pin.pin}`
				: `curl -fsSL ${origin}/install.sh | sudo sh -s -- --code ${code}`;
		case 'windows':
			return pin.kind === 'pin'
				? windowsPowerShell(
						`& ([scriptblock]::Create((curl.exe -fsSL --pinnedpubkey '${curlPin(pin.pin)}' -k ${origin}/install.ps1) -join [char]10)) -Code ${code} -PinCert '${pin.pin}'`
					)
				: windowsPowerShell(
						`${ALLOW_TLS_1_2}; & ([scriptblock]::Create((irm ${origin}/install.ps1))) -Code ${code}`
					);
	}
}

/** The command to run beside a downloaded agent, with the server, join code and any pin filled in. */
export function manualInstallCommand(
	os: 'linux' | 'windows',
	origin: string,
	code: string,
	pin: ServedPin
): string {
	switch (os) {
		case 'linux':
			return `chmod +x bmuster-agent && sudo ./bmuster-agent install --url ${origin} --code ${code}${pin.kind === 'pin' ? ` --pin-cert ${pin.pin}` : ''}`;
		case 'windows':
			return `.\\bmuster-agent.exe install --url ${origin} --code ${code}${pin.kind === 'pin' ? ` --pin-cert ${pin.pin}` : ''}`;
	}
}

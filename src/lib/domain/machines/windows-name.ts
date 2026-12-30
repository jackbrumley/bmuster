/**
 * Windows by the name people know it by (SPEC-MACHINE-DETAILS D16). Client and server Windows
 * share build numbers, so the build alone never decides. The edition (`EditionID`) does, not
 * the product type: Enterprise multi-session gives a server's product type, but is Windows 10 or 11.
 *
 * Builds: learn.microsoft.com/windows/release-health (release-information,
 * windows11-release-information, windows-server-release-info).
 */

const CLIENT_RELEASES: ReadonlyMap<string, string> = new Map([
	['10240', '10 1507'],
	['10586', '10 1511'],
	['14393', '10 1607'],
	['15063', '10 1703'],
	['16299', '10 1709'],
	['17134', '10 1803'],
	['17763', '10 1809'],
	['18362', '10 1903'],
	['18363', '10 1909'],
	['19041', '10 2004'],
	['19042', '10 20H2'],
	['19043', '10 21H1'],
	['19044', '10 21H2'],
	['19045', '10 22H2'],
	['22000', '11 21H2'],
	['22621', '11 22H2'],
	['22631', '11 23H2'],
	['26100', '11 24H2'],
	['26200', '11 25H2'],
	['26300', '11 26H2'],
	['28000', '11 26H1']
]);

const SERVER_RELEASES: ReadonlyMap<string, string> = new Map([
	['14393', '2016'],
	['16299', 'version 1709'],
	['17134', 'version 1803'],
	['17763', '2019'],
	['18362', 'version 1903'],
	['18363', 'version 1909'],
	['19041', 'version 2004'],
	['19042', 'version 20H2'],
	['20348', '2022'],
	['25398', 'version 23H2'],
	['26100', '2025']
]);

/** Long-term releases were called LTSB until 2018. */
const LTSB_BUILDS: ReadonlySet<string> = new Set(['10240', '14393']);

type Product = 'client' | 'multi-session' | 'server' | 'azure-stack-hci' | 'unknown';

function productOf(build: string, edition: string): Product {
	if (edition === 'ServerRdsh') {
		return 'multi-session';
	}
	if (edition.startsWith('ServerAzureStackHCI')) {
		return 'azure-stack-hci';
	}
	if (edition !== '') {
		return edition.startsWith('Server') ? 'server' : 'client';
	}
	// No edition reported: only a build that one product has can be named.
	const client = CLIENT_RELEASES.has(build);
	const server = SERVER_RELEASES.has(build);
	if (client === server) {
		return 'unknown';
	}
	return client ? 'client' : 'server';
}

function longTermSuffix(build: string, edition: string): string {
	if (!/^(IoT)?EnterpriseS(N|Eval|NEval)?$/.test(edition)) {
		return '';
	}
	return LTSB_BUILDS.has(build) ? ' LTSB' : ' LTSC';
}

/**
 * The name and version to show, e.g. `Windows Server` and `2016`. A build not in the tables,
 * or one that could be either product, shows its number instead of a guess.
 */
export function windowsName(build: string, edition: string): { name: string; version: string } {
	const unnamed = build === '' ? '' : `(build ${build})`;
	switch (productOf(build, edition)) {
		case 'client':
			return {
				name: 'Windows',
				version: `${CLIENT_RELEASES.get(build) ?? unnamed}${longTermSuffix(build, edition)}`.trim()
			};
		case 'multi-session':
			return {
				name: 'Windows',
				version: `${CLIENT_RELEASES.get(build) ?? unnamed} multi-session`.trim()
			};
		case 'server':
			return { name: 'Windows Server', version: SERVER_RELEASES.get(build) ?? unnamed };
		case 'azure-stack-hci':
			return { name: 'Azure Stack HCI', version: unnamed };
		case 'unknown':
			return { name: 'Windows', version: unnamed };
	}
}

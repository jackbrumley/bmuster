import { describe, expect, it } from 'vitest';
import { windowsName } from './windows-name.ts';

function label(build: string, edition: string): string {
	const { name, version } = windowsName(build, edition);
	return `${name} ${version}`.trim();
}

describe('D16: Windows is named from its build and edition together', () => {
	it.each([
		// One build, two products: the edition decides.
		['14393', 'ServerStandard', 'Windows Server 2016'],
		['14393', 'ServerDatacenter', 'Windows Server 2016'],
		['14393', 'ServerSolution', 'Windows Server 2016'],
		['14393', 'Professional', 'Windows 10 1607'],
		['17763', 'ServerStandard', 'Windows Server 2019'],
		['17763', 'ServerStandardEval', 'Windows Server 2019'],
		['17763', 'Enterprise', 'Windows 10 1809'],
		['20348', 'ServerDatacenter', 'Windows Server 2022'],
		['20348', 'ServerTurbine', 'Windows Server 2022'],
		['26100', 'ServerStandard', 'Windows Server 2025'],
		['26100', 'Professional', 'Windows 11 24H2'],
		// Semi-annual and annual channel servers.
		['16299', 'ServerStandardACor', 'Windows Server version 1709'],
		['17134', 'ServerDatacenterACor', 'Windows Server version 1803'],
		['18362', 'ServerDatacenterACor', 'Windows Server version 1903'],
		['18363', 'ServerDatacenterACor', 'Windows Server version 1909'],
		['19041', 'ServerDatacenterACor', 'Windows Server version 2004'],
		['19042', 'ServerDatacenterACor', 'Windows Server version 20H2'],
		['25398', 'ServerDatacenterACor', 'Windows Server version 23H2'],
		// Clients.
		['10240', 'Professional', 'Windows 10 1507'],
		['10586', 'Professional', 'Windows 10 1511'],
		['15063', 'Core', 'Windows 10 1703'],
		['16299', 'Professional', 'Windows 10 1709'],
		['17134', 'Professional', 'Windows 10 1803'],
		['18362', 'Professional', 'Windows 10 1903'],
		['18363', 'Professional', 'Windows 10 1909'],
		['19041', 'Professional', 'Windows 10 2004'],
		['19042', 'Education', 'Windows 10 20H2'],
		['19043', 'Professional', 'Windows 10 21H1'],
		['19044', 'Professional', 'Windows 10 21H2'],
		['19045', 'Core', 'Windows 10 22H2'],
		['22000', 'Professional', 'Windows 11 21H2'],
		['22621', 'Professional', 'Windows 11 22H2'],
		['22631', 'Enterprise', 'Windows 11 23H2'],
		['26200', 'Professional', 'Windows 11 25H2'],
		['26300', 'Professional', 'Windows 11 26H2'],
		['28000', 'Professional', 'Windows 11 26H1'],
		// Long-term releases, and multi-session (which calls itself a server, but is Windows 10 or 11).
		['14393', 'EnterpriseS', 'Windows 10 1607 LTSB'],
		['17763', 'EnterpriseSN', 'Windows 10 1809 LTSC'],
		['19044', 'IoTEnterpriseS', 'Windows 10 21H2 LTSC'],
		['26100', 'EnterpriseSEval', 'Windows 11 24H2 LTSC'],
		['19045', 'ServerRdsh', 'Windows 10 22H2 multi-session'],
		['26100', 'ServerRdsh', 'Windows 11 24H2 multi-session'],
		// Shares builds with Windows Server and is not one.
		['20348', 'ServerAzureStackHCICor', 'Azure Stack HCI (build 20348)']
	])('build %s, edition %s is %s', (build, edition, expected) => {
		expect(label(build, edition)).toBe(expected);
	});

	it.each([
		['31000', 'Professional', 'Windows (build 31000)'],
		['31000', 'ServerStandard', 'Windows Server (build 31000)'],
		['31000', 'ServerRdsh', 'Windows (build 31000) multi-session'],
		['20348', 'Professional', 'Windows (build 20348)'],
		['31000', '', 'Windows (build 31000)'],
		['', 'ServerStandard', 'Windows Server'],
		['', '', 'Windows']
	])('build %s, edition "%s" is not guessed: %s', (build, edition, expected) => {
		expect(label(build, edition)).toBe(expected);
	});

	it.each([
		['14393', 'Windows (build 14393)'],
		['17763', 'Windows (build 17763)'],
		['26100', 'Windows (build 26100)'],
		['20348', 'Windows Server 2022'],
		['25398', 'Windows Server version 23H2'],
		['19045', 'Windows 10 22H2'],
		['22631', 'Windows 11 23H2']
	])('build %s with no edition is named only when one product has it: %s', (build, expected) => {
		expect(label(build, '')).toBe(expected);
	});
});

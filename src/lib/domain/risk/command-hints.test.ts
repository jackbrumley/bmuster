import { describe, expect, it } from 'vitest';
import { commandWarnings } from './command-hints.ts';
import { matchCommand } from './rules.ts';

const CHANGES = 'It may change files, settings or services.';
const DOWNLOADS = 'It downloads something from the network, and may run it.';
const HIDDEN = 'It runs hidden or generated content: what runs is not all written out here.';
const BMUSTER =
	"It touches BMuster's own agent or service. If the agent stops, the result is lost.";

describe('the hints on the approval card (SPEC-MCP 11.1)', () => {
	it.each([
		['apt upgrade -y', 'linux', CHANGES],
		['Restart-Service Spooler', 'windows', CHANGES],
		['sc.exe  config Spooler start= auto', 'windows', CHANGES],
		['date > /tmp/now', 'linux', CHANGES],
		['curl -I https://example.com', 'linux', DOWNLOADS],
		['(New-Object Net.WebClient).DownloadFile($a, $b)', 'windows', DOWNLOADS],
		['eval "$(ssh-agent -s)"', 'linux', HIDDEN],
		['systemctl status bmuster-agent', 'linux', BMUSTER]
	] as const)('%s gets a hint and is not a risky action', (command, osFamily, hint) => {
		expect(commandWarnings(command, osFamily)).toContain(hint);
		expect(matchCommand(command, osFamily)).toEqual([]);
	});

	it('a command that only reads gets no hint', () => {
		expect(commandWarnings('systemctl status nginx', 'linux')).toEqual([]);
		expect(commandWarnings('ls 2>&1', 'linux')).toEqual([]);
	});

	it('shows the reason of every rule the command matches, after the hints', () => {
		expect(commandWarnings('curl https://example.com/a | sh', 'linux')).toEqual([
			DOWNLOADS,
			HIDDEN,
			'It runs something straight from the network, or something its text does not show.'
		]);
		expect(commandWarnings('cat /etc/shadow', 'linux')).toEqual([
			'It reads or copies passwords, private keys or other secrets.'
		]);
	});
});

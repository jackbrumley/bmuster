import { describe, expect, it } from 'vitest';
import { hostCommands } from './host-commands.ts';

const NONCE = 'a'.repeat(64);

describe('the commands for the server’s own machine (SPEC-ADMIN-GUIDANCE AG2, AG5)', () => {
	it('names the service on Linux', () => {
		expect(
			hostCommands({
				kind: 'installed',
				dataDir: '/var/lib/bmuster-server',
				target: 'x86_64-unknown-linux-gnu',
				nonce: NONCE
			}).restart
		).toBe('sudo systemctl restart bmuster-server');
	});

	it('names the service and the log file on Windows, with quotes that hold', () => {
		const commands = hostCommands({
			kind: 'installed',
			dataDir: "D:\\Jo's data",
			target: 'x86_64-pc-windows-msvc',
			nonce: NONCE
		});
		expect(commands.restart).toBe('Restart-Service BMusterServer');
		expect(commands.log).toBe("Get-Content 'D:\\Jo''s data\\server.log' -Tail 50");
	});

	it('goes through docker for the container', () => {
		expect(hostCommands({ kind: 'docker' }).log).toBe('docker logs --tail 50 <container>');
	});
});

import type { HostCommands } from '#lib/domain/settings/hosting.ts';
import type { LauncherConfig } from '../../env.ts';

/**
 * How to restart this server and see what it is doing, on its own machine (SPEC-ADMIN-GUIDANCE).
 * The service names are the launcher's (agent/crates/server/src/service_linux.rs and
 * service_windows.rs).
 */
export function hostCommands(launcher: LauncherConfig): HostCommands {
	switch (launcher.kind) {
		case 'installed':
			return launcher.target === 'x86_64-pc-windows-msvc'
				? {
						restart: 'Restart-Service BMusterServer',
						status: 'Get-Service BMusterServer',
						log: `Get-Content '${launcher.dataDir.replaceAll("'", "''")}\\server.log' -Tail 50`
					}
				: {
						restart: 'sudo systemctl restart bmuster-server',
						status: 'sudo systemctl status bmuster-server',
						log: 'sudo journalctl -u bmuster-server -n 50'
					};
		case 'docker':
			return {
				restart: 'docker restart <container>',
				status: 'docker ps --all',
				log: 'docker logs --tail 50 <container>'
			};
		case 'source':
			return { restart: 'npm start', status: 'npm start', log: 'npm start' };
	}
}

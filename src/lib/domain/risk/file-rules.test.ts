import { describe, expect, it } from 'vitest';
import { matchFileAction } from './file-rules.ts';

describe('the risky-action rules for files (SPEC-RISKY-ACTIONS)', () => {
	it.each([
		['download', '/etc/shadow', 'linux', 'reads-secrets'],
		['download', '/srv/app/.env', 'linux', 'reads-secrets'],
		['download', '/home/sam/.ssh/id_ed25519', 'linux', 'reads-secrets'],
		['download', '/home/sam/.ssh', 'linux', 'reads-secrets'],
		['download', 'C:\\Windows\\System32\\config\\SAM', 'windows', 'reads-secrets'],
		['download', 'c:/windows/system32/CONFIG/security', 'windows', 'reads-secrets'],
		[
			'download',
			'C:\\Users\\sam\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Login Data',
			'windows',
			'reads-secrets'
		],
		['download', 'D:\\certificates\\web.pfx', 'windows', 'reads-secrets'],
		['download', '/var/lib/bmuster-server/bmuster.db', 'linux', 'touches-bmuster'],
		['download', 'C:\\ProgramData\\BMuster Server\\bmuster.db', 'windows', 'touches-bmuster'],
		['delete', '/opt/bmuster/versions/current/bmuster-agent', 'linux', 'touches-bmuster'],
		['upload', 'C:\\Program Files\\BMuster\\bmuster-agent.exe', 'windows', 'touches-bmuster'],
		['new-folder', '/var/lib/bmuster/versions/9.9.9', 'linux', 'touches-bmuster'],
		['delete', '/var/log/auth.log', 'linux', 'hides-tracks'],
		['rename', 'C:\\Windows\\System32\\winevt\\Logs\\Security.evtx', 'windows', 'hides-tracks'],
		['delete', '/home/sam/.bash_history', 'linux', 'hides-tracks'],
		['delete', '/etc/ufw/user.rules', 'linux', 'turns-off-protection'],
		['upload', '/etc/selinux/config', 'linux', 'turns-off-protection'],
		['delete', '/var/backups/db/monday.sql.gz', 'linux', 'destroys-data'],
		['delete', 'E:\\WindowsImageBackup', 'windows', 'destroys-data'],
		['upload', '/root/.ssh/authorized_keys', 'linux', 'makes-way-back-in'],
		[
			'upload',
			'C:\\ProgramData\\ssh\\administrators_authorized_keys',
			'windows',
			'makes-way-back-in'
		],
		['upload', '/etc/cron.d/refresh', 'linux', 'makes-way-back-in'],
		['upload', '/etc/systemd/system/refresh.service', 'linux', 'makes-way-back-in'],
		[
			'upload',
			'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\StartUp\\a.lnk',
			'windows',
			'makes-way-back-in'
		],
		['rename', 'C:\\Windows\\System32\\sethc.exe', 'windows', 'makes-way-back-in']
	] as const)('%s %s', (action, path, osFamily, rule) => {
		expect(matchFileAction({ action, path, newPath: null, osFamily })).toContain(rule);
	});

	it.each([
		['/etc/shadow', '/etc/notes.txt', 'linux'],
		['/home/sam/.ssh', '/home/sam/stuff', 'linux'],
		['/srv/app/.env', '/srv/app/readme.txt', 'linux'],
		['D:\\certificates\\web.pfx', 'D:\\certificates\\web.jpg', 'windows']
	] as const)('RA2: a secret renamed to look harmless: %s to %s', (path, newPath, osFamily) => {
		expect(matchFileAction({ action: 'rename', path, newPath, osFamily })).toContain(
			'reads-secrets'
		);
	});

	it('RA2: a rename is looked at under its new name too, and .env to .env.old is ordinary', () => {
		const rename = (path: string, newPath: string) =>
			matchFileAction({ action: 'rename', path, newPath, osFamily: 'linux' });
		expect(rename('/root/.ssh/keys', '/root/.ssh/authorized_keys')).toContain('makes-way-back-in');
		expect(rename('/srv/app/.env', '/srv/app/.env.old')).toEqual([]);
	});

	it.each([
		['list', '/home/sam', 'linux'],
		['list', '/etc', 'linux'],
		['list', 'C:\\Windows\\System32\\config', 'windows'],
		['download', '/var/log/syslog', 'linux'],
		['download', '/var/log/auth.log', 'linux'],
		['download', '/srv/app/.env.example', 'linux'],
		['download', '/home/sam/.ssh/id_ed25519.pub', 'linux'],
		['download', 'C:\\ProgramData\\BMuster\\agent.log', 'windows'],
		['download', 'C:\\Users\\sam\\Downloads\\BMuster\\report.pdf', 'windows'],
		['download', 'C:\\Users\\sam\\Documents\\Cookies', 'windows'],
		['upload', 'C:\\Users\\sam\\Downloads\\BMuster\\installer.exe', 'windows'],
		['upload', '/srv/app/.env', 'linux'],
		['upload', '/var/backups/db/tuesday.sql.gz', 'linux'],
		['upload', '/etc/nginx/nginx.conf', 'linux'],
		['delete', '/tmp/old.log', 'linux'],
		['delete', '/var/log/nginx/access.log.4.gz', 'linux'],
		['delete', 'C:\\Users\\sam\\Desktop\\old.txt', 'windows'],
		['rename', '/home/sam/notes.txt', 'linux'],
		['new-folder', '/home/sam/.ssh', 'linux'],
		['new-folder', 'D:\\Shares\\Backups', 'windows']
	] as const)('ordinary: %s %s', (action, path, osFamily) => {
		expect(matchFileAction({ action, path, newPath: null, osFamily })).toEqual([]);
	});
});

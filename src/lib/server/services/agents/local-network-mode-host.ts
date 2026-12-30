import { SETTING_DEFINITIONS } from '#lib/domain/settings/settings-definitions.ts';
import type { CertificateNames } from '../../crypto/self-signed-certificate.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { alertAdmins } from '../notifications/security-alerts.ts';
import { getSetting, updateSettingAsSystem } from '../settings/settings.ts';
import { localCertificate } from './local-tls.ts';

/**
 * `bmuster-server local-network-mode on | off` (SPEC-ADMIN-SAFETY part 2): the same change as
 * Settings makes, for someone with a shell on the server when nobody can open the console. It is
 * audited with actor system and alerts the admins. The running server notices it and tells the
 * agents (`followNextCertificate`); it applies at the next restart.
 */
export function setLocalNetworkModeFromHost(
	database: AppDatabase,
	on: boolean,
	secretsKey: Buffer,
	names: CertificateNames,
	now: number
): { kind: 'changed' } | { kind: 'unchanged' } {
	return database.transaction((transaction) => {
		if (getSetting(transaction, 'localNetworkMode') === on) {
			return { kind: 'unchanged' };
		}
		if (on) {
			localCertificate(transaction, secretsKey, names, now);
		}
		updateSettingAsSystem(transaction, 'localNetworkMode', on, 'the server command line', now);
		alertAdmins(
			transaction,
			{ kind: 'settings-changed', settings: [SETTING_DEFINITIONS.localNetworkMode.label] },
			{ kind: 'command-line' },
			now
		);
		return { kind: 'changed' };
	});
}

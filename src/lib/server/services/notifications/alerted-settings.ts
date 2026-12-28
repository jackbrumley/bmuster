import { SETTING_DEFINITIONS, type SettingKey } from '#lib/domain/settings/settings-definitions.ts';
import { EMAIL_SETTING_DEFINITIONS } from '#lib/domain/settings/email-settings-definitions.ts';
import { TRUSTED_PROXIES_LABEL, type ProxyChange } from '#lib/domain/settings/trusted-proxies.ts';
import type { UpdateEmailSettingsRequest } from '#lib/schemas/email/email.ts';
import type { AppDatabase } from '../../database/connection.ts';
import { updateEmailSettings, type EmailSettingsChange } from '../settings/email-settings.ts';
import { getSetting, updateSetting, type SettingChange } from '../settings/settings.ts';
import { saveTrustedProxies, type TrustedProxiesChange } from '../settings/trusted-proxies.ts';
import { alertAdmins, type ChangedBy } from './security-alerts.ts';

/**
 * Saving a setting from the console, with the alert its change calls for (SPEC-SECURITY-HARDENING
 * A9). The settings area is a foundation and cannot know about notifications (AGENTS.md section
 * 6), so the two meet here; routes save settings only through this.
 */

/** Saves one setting; a changed security setting alerts the admins. */
export function changeSetting(
	database: AppDatabase,
	by: ChangedBy,
	key: SettingKey,
	value: unknown,
	now: number
): SettingChange {
	return database.transaction((transaction) => {
		const before = getSetting(transaction, key);
		const change = updateSetting(transaction, by.userId, key, value, now);
		if (
			change.kind === 'changed' &&
			SETTING_DEFINITIONS[key].section === 'security' &&
			getSetting(transaction, key) !== before
		) {
			alertAdmins(
				transaction,
				{ kind: 'settings-changed', settings: [SETTING_DEFINITIONS[key].label] },
				{ kind: 'user', ...by },
				now
			);
		}
		return change;
	});
}

/** Saves the email settings; one alert names everything that changed. */
export function changeEmailSettings(
	database: AppDatabase,
	by: ChangedBy,
	input: UpdateEmailSettingsRequest,
	secretsKey: Buffer,
	now: number
): EmailSettingsChange {
	return database.transaction((transaction) => {
		const change = updateEmailSettings(transaction, by.userId, input, secretsKey, now);
		if (change.kind === 'changed' && change.changed.length > 0) {
			alertAdmins(
				transaction,
				{
					kind: 'settings-changed',
					settings: change.changed.map((key) => `Email: ${EMAIL_SETTING_DEFINITIONS[key].label}`)
				},
				{ kind: 'user', ...by },
				now
			);
		}
		return change;
	});
}

/** Trusts one more proxy, or one fewer, and alerts the admins (SPEC-PROXY rule 7). */
export function changeTrustedProxies(
	database: AppDatabase,
	by: ChangedBy,
	change: ProxyChange,
	now: number
): TrustedProxiesChange {
	return saveTrustedProxies(
		database,
		by.userId,
		change,
		(transaction) => {
			alertAdmins(
				transaction,
				{ kind: 'settings-changed', settings: [TRUSTED_PROXIES_LABEL] },
				{ kind: 'user', ...by },
				now
			);
		},
		now
	);
}

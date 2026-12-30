import { refreshAll } from '$app/navigation';
import type { SettingKey } from '#lib/domain/settings/settings-definitions.ts';
import { settingsReplySchema } from '#lib/schemas/settings/settings.ts';
import { showToast } from '#lib/ui/toast.svelte.ts';
import { apiRequest } from '#lib/utils/api-client.ts';

/** Saves one server setting, says so (or why not), and refreshes the page. */
export async function saveSetting(
	key: SettingKey,
	value: string | boolean,
	saved: string
): Promise<{ kind: 'saved' } | { kind: 'refused'; message: string }> {
	const result = await apiRequest({
		method: 'PATCH',
		url: '/api/settings',
		body: { key, value },
		reply: settingsReplySchema
	});
	showToast(result.ok ? saved : result.message, result.ok ? 'success' : 'error');
	await refreshAll();
	return result.ok ? { kind: 'saved' } : { kind: 'refused', message: result.message };
}

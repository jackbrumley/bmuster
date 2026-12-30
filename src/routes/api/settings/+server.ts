import { SETTING_DEFINITIONS } from '#lib/domain/settings/settings-definitions.ts';
import { updateSettingRequestSchema } from '#lib/schemas/settings/settings.ts';
import { database } from '#lib/server/database/app-database.ts';
import { env } from '#lib/server/env.ts';
import { rechecked } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import { clientTrace } from '#lib/server/hooks/client-address.ts';
import {
	lanCertificateNames,
	localNetworkModeChanged
} from '#lib/server/services/agents/local-tls.ts';
import { changeSetting } from '#lib/server/services/notifications/alerted-settings.ts';
import { listSettings } from '#lib/server/services/settings/settings.ts';
import { servedCertificate } from '#lib/server/tls/served-certificate.ts';
import { invalidRequest, readJson } from '../replies.server.ts';
import type { RequestHandler } from './$types';

const PROXY_FIRST =
	'Trust your reverse proxy first, under Trusted proxies. Until then everyone has the proxy’s address, and one block would hit everyone.';

/** GET /api/settings: every server setting with its current value (admins). */
export const GET: RequestHandler = route.admin(() =>
	Response.json({ settings: listSettings(database) })
);

/** The security settings ask who is there (SPEC-RECHECK A3), and so does anything unknown. */
function isSecuritySetting(body: unknown): boolean {
	const parsed = updateSettingRequestSchema.safeParse(body);
	return !parsed.success || SETTING_DEFINITIONS[parsed.data.key].section === 'security';
}

/**
 * PATCH /api/settings: change one setting; audited (SPEC-SIGN-IN S16). Local
 * network mode also makes its certificate and tells agents (SPEC-INSTALL-OPTIONS L7).
 */
export const PATCH: RequestHandler = route.admin(
	rechecked(async (event, { user }) => {
		const { request } = event;
		const parsed = updateSettingRequestSchema.safeParse(await readJson(request));
		if (!parsed.success) {
			return invalidRequest(parsed.error);
		}
		// Behind a proxy nobody trusts yet everyone has its address: a block would hit everyone
		// (SPEC-SECURITY-TAB, Security).
		const { claim } = clientTrace(event);
		if (
			parsed.data.key === 'addressBlocking' &&
			parsed.data.value === 'on' &&
			claim.kind === 'claimed' &&
			claim.by === 'connection'
		) {
			return Response.json({ message: PROXY_FIRST }, { status: 409 });
		}
		const now = Date.now();
		const result = changeSetting(
			database,
			{ userId: user.id, ip: event.getClientAddress() },
			parsed.data.key,
			parsed.data.value,
			now
		);
		switch (result.kind) {
			case 'changed':
				if (parsed.data.key === 'localNetworkMode') {
					localNetworkModeChanged(
						database,
						env.secretsKey,
						servedCertificate(),
						lanCertificateNames(),
						now
					);
				}
				return Response.json({ settings: result.settings });
			case 'invalid':
				return Response.json({ message: result.message }, { status: 400 });
		}
	}, isSecuritySetting)
);

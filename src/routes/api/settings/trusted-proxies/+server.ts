import type { ProxyChange } from '#lib/domain/settings/trusted-proxies.ts';
import { trustedProxyRequestSchema } from '#lib/schemas/settings/trusted-proxies.ts';
import { database } from '#lib/server/database/app-database.ts';
import { rechecked } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import { changeTrustedProxies } from '#lib/server/services/notifications/alerted-settings.ts';
import { invalidRequest, readJson } from '../../replies.server.ts';
import type { RequestHandler } from './$types';

/** One change to the list: asks who is there, is audited and alerts admins (SPEC-PROXY rule 7). */
const changing = (kind: ProxyChange['kind']) =>
	rechecked(async (event, { user }) => {
		const parsed = trustedProxyRequestSchema.safeParse(await readJson(event.request));
		if (!parsed.success) {
			return invalidRequest(parsed.error);
		}
		const result = changeTrustedProxies(
			database,
			{ userId: user.id, ip: event.getClientAddress() },
			{ kind, proxy: parsed.data.proxy },
			Date.now()
		);
		return result.kind === 'changed'
			? Response.json({ proxies: result.proxies })
			: Response.json({ message: result.message }, { status: result.status });
	});

/** POST /api/settings/trusted-proxies: trusts one more address or range. */
export const POST: RequestHandler = route.admin(changing('add'));

/** DELETE /api/settings/trusted-proxies: stops trusting one. */
export const DELETE: RequestHandler = route.admin(changing('remove'));

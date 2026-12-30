import { createProviderRequestSchema } from '#lib/schemas/auth/identity-providers.ts';
import { database } from '#lib/server/database/app-database.ts';
import { env } from '#lib/server/env.ts';
import { rechecked } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import { listProviders } from '#lib/server/services/auth/identity-providers.ts';
import { discoverProvider } from '#lib/server/services/auth/oidc-sign-in.ts';
import { saveNewProvider } from '#lib/server/services/auth/save-provider.ts';
import { invalidRequest, readJson } from '../replies.server.ts';
import type { RequestHandler } from './$types';

/** GET /api/identity-providers: every provider, never a secret (admins). */
export const GET: RequestHandler = route.admin(() =>
	Response.json({ providers: listProviders(database) })
);

/** POST /api/identity-providers: add a provider (SPEC-SIGN-IN S9). */
export const POST: RequestHandler = route.admin(
	rechecked(async ({ request, getClientAddress }, { user }) => {
		const parsed = createProviderRequestSchema.safeParse(await readJson(request));
		if (!parsed.success) {
			return invalidRequest(parsed.error);
		}
		const saved = await saveNewProvider(
			database,
			{ userId: user.id, ip: getClientAddress() },
			parsed.data,
			{ secretsKey: env.secretsKey, discover: discoverProvider },
			Date.now()
		);
		return saved.kind === 'done'
			? Response.json({ provider: saved.provider }, { status: 201 })
			: Response.json({ message: saved.message }, { status: 400 });
	})
);

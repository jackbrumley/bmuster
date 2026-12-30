import { updateProviderRequestSchema } from '#lib/schemas/auth/identity-providers.ts';
import { database } from '#lib/server/database/app-database.ts';
import { env } from '#lib/server/env.ts';
import { rechecked } from '#lib/server/guards/rechecked.ts';
import { route } from '#lib/server/guards/route.ts';
import { deleteProvider } from '#lib/server/services/auth/identity-providers.ts';
import { discoverProvider } from '#lib/server/services/auth/oidc-sign-in.ts';
import { saveProvider } from '#lib/server/services/auth/save-provider.ts';
import { invalidRequest, readJson } from '../../replies.server.ts';
import type { RequestHandler } from './$types';

const NOT_FOUND = { message: 'No sign-in provider with this id.' };

/** PATCH /api/identity-providers/<id>: change a provider; the secret is kept unless replaced. */
export const PATCH: RequestHandler = route.admin(
	rechecked(async ({ request, params, getClientAddress }, { user }) => {
		const parsed = updateProviderRequestSchema.safeParse(await readJson(request));
		if (!parsed.success) {
			return invalidRequest(parsed.error);
		}
		const change = await saveProvider(
			database,
			{ userId: user.id, ip: getClientAddress() },
			params.id,
			parsed.data,
			{ secretsKey: env.secretsKey, discover: discoverProvider },
			Date.now()
		);
		switch (change.kind) {
			case 'done':
				return Response.json({ provider: change.provider });
			case 'not-found':
				return Response.json(NOT_FOUND, { status: 404 });
			case 'refused':
				return Response.json({ message: change.message }, { status: 400 });
		}
	})
);

/** DELETE /api/identity-providers/<id>: people linked through it keep their accounts. */
export const DELETE: RequestHandler = route.admin(
	rechecked(({ params, getClientAddress }, { user }) =>
		deleteProvider(database, { userId: user.id, ip: getClientAddress() }, params.id, Date.now())
			? Response.json({ deleted: true })
			: Response.json(NOT_FOUND, { status: 404 })
	)
);

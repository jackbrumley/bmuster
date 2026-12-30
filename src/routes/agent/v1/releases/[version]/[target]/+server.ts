import { openAsBlob } from 'node:fs';
import { error } from '@sveltejs/kit';
import { dev } from '$app/env';
import { env } from '#lib/server/env.ts';
import { isAgentTarget } from '#lib/domain/machines/agent-release.ts';
import { releaseFile } from '#lib/server/services/agents/releases.ts';
import { route } from '#lib/server/guards/route.ts';
import type { RequestHandler } from './$types';

/** GET /agent/v1/releases/<version>/<target>: the agent binary. Public; it is not secret. */
export const GET: RequestHandler = route.public(async ({ params }) => {
	if (!isAgentTarget(params.target)) {
		error(400, `Unknown target '${params.target}'`);
	}
	const release = releaseFile(
		env.releasesPath,
		env.agentTestBuildsPath,
		params.version,
		params.target,
		dev ? 'any' : 'signed'
	);
	if (release === undefined) {
		error(404, 'No such agent build');
	}
	// Read from the disk as it is sent: a whole fleet updating at once must not fill the memory.
	return new Response(await openAsBlob(release.path), {
		headers: {
			'content-type': 'application/octet-stream',
			'content-length': String(release.size),
			'content-disposition': `attachment; filename="${release.fileName}"`
		}
	});
});

import type { RequestEvent } from '@sveltejs/kit';

/** A hook's refusal, in the form whoever asked can show: a page's form, a script or a person. */
export function refuseRequest(event: RequestEvent, status: 413 | 429, message: string): Response {
	const { headers } = event.request;
	if (headers.get('x-sveltekit-action') === 'true') {
		return Response.json({ type: 'error', status, error: { message } }, { status });
	}
	return headers.get('accept')?.includes('text/html') === true
		? new Response(message, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } })
		: Response.json({ message }, { status });
}

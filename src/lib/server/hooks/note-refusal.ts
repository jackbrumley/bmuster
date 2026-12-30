import type { RequestEvent } from '@sveltejs/kit';
import type { RefusalKind } from '#lib/domain/security/address-blocking.ts';
import { addressWatch, isFromAnotherSite } from '../services/limits/refusals.ts';
import { isHarmless } from '../services/security/address-guard.ts';
import { clientTrace } from './client-address.ts';

/** Reports a request a hook turned away (SPEC-SECURITY-TAB 2). The route, when there is one, says enough. */
export function noteRefused(event: RequestEvent, kind: RefusalKind): void {
	const watch = addressWatch();
	if (watch === undefined) {
		return;
	}
	const { address, claim } = clientTrace(event);
	watch.refused({
		address,
		kind,
		path: event.route.id ?? event.url.pathname,
		harmless: isHarmless({
			crossSite: isFromAnotherSite({
				host: event.request.headers.get('host'),
				fetchSite: event.request.headers.get('sec-fetch-site'),
				from: event.request.headers.get('origin') ?? event.request.headers.get('referer')
			}),
			throughUntrustedProxy: claim.kind === 'claimed' && claim.by === 'connection',
			address,
			path: event.url.pathname
		})
	});
}

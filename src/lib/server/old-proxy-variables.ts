/**
 * ADDRESS_HEADER and XFF_DEPTH are gone (SPEC-PROXY rule 8): **security work**. They made
 * adapter-node believe X-Forwarded-For from anyone, and refuse every request without it. It still
 * reads them as its handler loads, so server.ts takes them out of the environment before that.
 */
const OLD_VARIABLES = ['ADDRESS_HEADER', 'XFF_DEPTH'] as const;

/** Removes them from `environment`; the line for the log when any was set. */
export function dropOldProxyVariables(
	environment: Record<string, string | undefined>
): string | undefined {
	const set = OLD_VARIABLES.filter((name) => environment[name] !== undefined);
	for (const name of set) {
		Reflect.deleteProperty(environment, name);
	}
	return set.length === 0
		? undefined
		: `BMuster: ${set.join(' and ')} ${set.length === 1 ? 'is' : 'are'} no longer used and can be removed. Behind a proxy, an admin trusts it in Settings → Security → Trusted proxies.`;
}

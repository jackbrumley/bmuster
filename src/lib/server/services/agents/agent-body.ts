/** A signed request's body as JSON, or undefined when it is not JSON (the schema then refuses it). */
export function agentJson(body: Uint8Array): unknown {
	try {
		return JSON.parse(new TextDecoder().decode(body));
	} catch {
		return undefined;
	}
}

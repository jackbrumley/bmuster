/** Goes to another site's page, such as a provider's sign-in. A module of its own so tests stay put. */
export function leaveFor(url: string): void {
	window.location.assign(url);
}

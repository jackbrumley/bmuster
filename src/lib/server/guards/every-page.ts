/**
 * Reading the path makes a layout load again on every page below it, not only on the first
 * (SPEC-LIVE LV4), so that nothing it shows is older than the page it surrounds.
 */
export function loadsOnEveryPage(url: URL): string {
	return url.pathname;
}

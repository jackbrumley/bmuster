/** What `$app/state` says on a console page, for `vi.mock`: tests have no router. */
export const page = {
	url: new URL('https://bmuster.example-company.com.au/'),
	route: { id: '/(console)' },
	params: {},
	status: 200,
	error: null
};

export const navigating = { to: null };

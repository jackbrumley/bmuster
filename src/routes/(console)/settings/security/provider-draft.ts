import {
	DEFAULT_SCOPES,
	providerPreset,
	type IdentityProviderView,
	type NewPeopleMode,
	type ProviderKind
} from '#lib/domain/auth/identity-provider.ts';

/** A sign-in provider while it is being edited. The secret starts empty: it is write-only. */
export type ProviderDraft = {
	kind: ProviderKind;
	name: string;
	issuer: string;
	clientId: string;
	clientSecret: string;
	/** As typed, with spaces between. */
	scopes: string;
	newPeople: NewPeopleMode;
	enabled: 'on' | 'off';
};

export function newProviderDraft(): ProviderDraft {
	return {
		kind: 'microsoft-entra',
		name: providerPreset('microsoft-entra').name,
		issuer: '',
		clientId: '',
		clientSecret: '',
		scopes: DEFAULT_SCOPES.join(' '),
		newPeople: 'invited',
		enabled: 'on'
	};
}

export function providerDraftOf(provider: IdentityProviderView): ProviderDraft {
	return {
		kind: provider.kind,
		name: provider.name,
		issuer: provider.issuer,
		clientId: provider.clientId,
		clientSecret: '',
		scopes: provider.scopes.join(' '),
		newPeople: provider.newPeople,
		enabled: provider.enabled ? 'on' : 'off'
	};
}

/** The request body without the secret, which a new provider and a saved one send differently. */
export function providerFieldsOf(draft: ProviderDraft): Record<string, unknown> {
	return {
		name: draft.name,
		kind: draft.kind,
		issuer: draft.issuer.trim(),
		clientId: draft.clientId,
		scopes: draft.scopes.split(/\s+/).filter((scope) => scope !== ''),
		newPeople: draft.newPeople,
		enabled: draft.enabled === 'on'
	};
}

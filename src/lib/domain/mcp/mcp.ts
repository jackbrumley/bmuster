import type { ApproverMode } from '#lib/domain/commands/assistant-runs.ts';

/**
 * AI assistants connected over MCP (SPEC-MCP). Any assistant that speaks MCP can connect:
 * Claude, ChatGPT or another. Browser-safe: the shapes the console and the server share.
 */

/** What a token may be used for (SPEC-MCP 8.2). */
export const MCP_SCOPES = ['machines:read', 'commands:run', 'offline_access'] as const;

export type McpScope = (typeof MCP_SCOPES)[number];

/** A client that asks for no scope gets the tools, without a refresh token. */
export const DEFAULT_SCOPES: readonly McpScope[] = ['machines:read', 'commands:run'];

/**
 * Every grant holds `machines:read` and `commands:run` together. A grant allowed before step 2
 * (v0.4.27) holds `machines:read` only; its person was told then that every command would wait for
 * their approval, so it may ask too, and nobody has to reconnect (SPEC-MCP 17, the scope step-up).
 * What an assistant can do is still decided by the access rules (`ai-view`, `ai-commands`) and by a person
 * approving each command in the console.
 */
export function withImpliedScopes(scopes: readonly McpScope[]): McpScope[] {
	return MCP_SCOPES.filter(
		(scope) =>
			scopes.includes(scope) ||
			((scope === 'machines:read' || scope === 'commands:run') &&
				(scopes.includes('machines:read') || scopes.includes('commands:run')))
	);
}

export function isMcpScope(scope: string): scope is McpScope {
	return MCP_SCOPES.some((known) => known === scope);
}

/** What the consent screen says each scope allows. */
export function scopeLabel(scope: McpScope): string {
	switch (scope) {
		case 'machines:read':
			return 'See the machines open to AI, of those you can see yourself (AI can view or AI commands): names, systems, status, disks and recent activity.';
		case 'commands:run':
			return 'Ask to run commands on the machines where you have Run commands and AI commands. Each one waits for a person to approve it in BMuster.';
		case 'offline_access':
			return 'Stay connected until you disconnect it, or for 30 days.';
	}
}

/** How long after its last use a grant counts as "connected" in the console header (M15). */
export const CONNECTED_WINDOW_MS = 10 * 60_000;

/**
 * Who a client is: a Client ID Metadata Document ties its name to the host that serves the
 * document (verified); a registered client's name is only its own claim (unverified).
 */
type ClientIdentity = { kind: 'verified'; host: string } | { kind: 'unverified' };

export type AssistantName = { name: string; identity: ClientIdentity };

/** "Claude Code", or "unverified client Foo": how Activity and the console name a client. */
export function assistantLabel(assistant: AssistantName): string {
	switch (assistant.identity.kind) {
		case 'verified':
			return assistant.name;
		case 'unverified':
			return `unverified client ${assistant.name}`;
	}
}

/** Where the consent screen says the browser goes back to after Allow. */
export type RedirectTarget = { kind: 'web'; host: string } | { kind: 'loopback' };

/** One connection as the Account page and Settings → AI assistants list it. */
export type GrantView = {
	id: string;
	assistant: AssistantName;
	userName: string;
	createdIso: string;
	lastUsed: { kind: 'never' } | { kind: 'used'; atIso: string; ip: string };
	/** Used within the last 10 minutes. */
	active: boolean;
};

/** The person's assistant in use right now, for the console header (M15). */
export type AssistantStatus = { kind: 'none' } | { kind: 'connected'; name: string };

/** The connect group as Settings → AI assistants shows it. */
type McpGroupChoice =
	| { kind: 'none' }
	| { kind: 'group'; id: string; name: string }
	/** The setting names a group that has since been deleted: nobody may connect. */
	| { kind: 'missing'; id: string };

export type McpSettingsView = { enabled: boolean; userGroup: McpGroupChoice };

/** Who may approve an assistant's request, as Settings → AI assistants shows it (M19). */
export type ApproverSettingsView = {
	mode: ApproverMode;
	group: McpGroupChoice;
};

/** Whether AI assistants can connect now, and whether this person may connect one. */
export type ConnectState = 'on' | 'off' | 'not-allowed';

/** The address people paste into their assistant: this server's own `/mcp`. */
export function mcpServerUrl(origin: string): string {
	return `${origin}/mcp`;
}

/**
 * What assistants may reach (SPEC-MCP M58–M62), always within what their person may do:
 * `rules`, only machines an access rule opens to AI; `view`, every machine the person sees, to
 * read; `ask`, also asking to run commands wherever the person holds Run commands.
 */
export const AI_REACHES = ['rules', 'view', 'ask'] as const;

export type AiReach = (typeof AI_REACHES)[number];

export function aiReachLabel(reach: AiReach): string {
	switch (reach) {
		case 'rules':
			return 'Only machines I choose with access rules';
		case 'view':
			return 'Machines each person can see, read only';
		case 'ask':
			return 'Machines each person can see, and ask to run commands';
	}
}

/** One person who may connect an assistant, and how many machines it reaches as them (M61). */
type AiPersonReach = { userId: string; name: string; canView: number; canAsk: number };

/**
 * What assistants reach now, on Settings → AI assistants. `allMachinesRule`: the connect group's
 * rule that opens All machines to AI, which also shows its people every machine. `no-group` while
 * nobody may connect.
 */
export type AiAccessView =
	| { kind: 'no-group' }
	| {
			kind: 'group';
			reach: AiReach;
			people: AiPersonReach[];
			allMachinesRule: { kind: 'none' } | { kind: 'rule'; groupName: string };
	  };

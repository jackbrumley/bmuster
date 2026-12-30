/** What the console layout gives every page when there is nothing to tell: no notice, no update. */
export const QUIET_CONSOLE = {
	localNetworkMode: false,
	serverUpdate: null,
	runCommands: false,
	assistant: { kind: 'none' as const },
	approvals: { kind: 'hidden' as const },
	securityAlerts: [],
	unknownProxy: null,
	hosting: null,
	backups: null,
	signedIn: true
};

import { database } from '#lib/server/database/app-database.ts';
import { page } from '#lib/server/guards/page.ts';
import { clientTrace } from '#lib/server/hooks/client-address.ts';
import { localTlsStatus } from '#lib/server/services/agents/local-tls.ts';
import { listProviders, onlyWayIn } from '#lib/server/services/auth/identity-providers.ts';
import { machineAddresses } from '#lib/server/services/machines/machine-addresses.ts';
import { riskRulesView } from '#lib/server/services/risk/manage-rules.ts';
import { addressActivity } from '#lib/server/services/security/address-rules.ts';
import { logForwardingView } from '#lib/server/services/security/log-forwarding.ts';
import { securityFacts } from '#lib/server/services/security/security-facts.ts';
import { listSettings } from '#lib/server/services/settings/settings.ts';
import { trustedProxies } from '#lib/server/services/settings/trusted-proxies.ts';
import { servedCertificate } from '#lib/server/tls/served-certificate.ts';
import type { PageServerLoad } from './$types';

/**
 * Settings → Security (SPEC-SECURITY-TAB): Status, the security settings, sign-in providers
 * (SPEC-SIGN-IN S9; their secrets never leave the server), local network mode
 * (SPEC-INSTALL-OPTIONS L1) and the trusted proxies (SPEC-PROXY). Admins only.
 */
export const load: PageServerLoad = page.admin((event) => ({
	settings: listSettings(database),
	facts: securityFacts(database),
	providers: listProviders(database),
	onlyWayIn: onlyWayIn(database),
	localTls: localTlsStatus(database, servedCertificate()),
	machines: machineAddresses(database),
	now: Date.now(),
	forwarding: logForwardingView(database),
	addresses: addressActivity(database, Date.now()),
	riskRules: riskRulesView(database, Date.now()),
	proxies: { trusted: trustedProxies(database), you: clientTrace(event) }
}));

import * as oidc from 'openid-client';
import { describe, expect, it, vi } from 'vitest';
import type { Discover } from './oidc-sign-in.ts';
import { keptDiscovery } from './provider-discovery.ts';

const ACME = { issuer: 'https://id.example', clientId: 'a', clientSecret: 'one' };
const found = () => new oidc.Configuration({ issuer: ACME.issuer }, ACME.clientId);

describe("a provider's endpoints between sign-ins (SPEC-ADMIN-SAFETY part 14)", () => {
	it('AS26: asks once in five minutes, and again when anything about the provider changed', async () => {
		let now = 0;
		const discover = vi.fn<Discover>(() => Promise.resolve(found()));
		const kept = keptDiscovery(discover, () => now);
		await kept(ACME);
		await kept(ACME);
		expect(discover).toHaveBeenCalledTimes(1);
		await kept({ ...ACME, clientSecret: 'two' });
		expect(discover).toHaveBeenCalledTimes(2);
		now = 5 * 60_000;
		await kept(ACME);
		expect(discover).toHaveBeenCalledTimes(3);
	});

	it('AS26: a failure is not kept', async () => {
		const discover = vi
			.fn<Discover>()
			.mockRejectedValueOnce(new Error('unreachable'))
			.mockResolvedValue(found());
		const kept = keptDiscovery(discover, () => 0);
		await expect(kept(ACME)).rejects.toThrow('unreachable');
		await expect(kept(ACME)).resolves.toBeInstanceOf(oidc.Configuration);
	});
});

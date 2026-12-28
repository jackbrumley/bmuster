import { expect, it, vi } from 'vitest';
import { hashPassword, verifyPassword } from './passwords.ts';

/** How many Argon2 jobs were running at once, at most. */
const jobs = vi.hoisted(() => ({ running: 0, most: 0 }));

vi.mock('@node-rs/argon2', () => {
	const job = async <T>(result: T): Promise<T> => {
		jobs.running += 1;
		jobs.most = Math.max(jobs.most, jobs.running);
		await new Promise((resolve) => {
			setTimeout(resolve, 5);
		});
		jobs.running -= 1;
		return result;
	};
	return {
		hash: () => job('hashed'),
		verify: (_hash: string, password: string) =>
			password === 'broken'
				? job(undefined).then(() => {
						throw new Error('not a hash');
					})
				: job(true)
	};
});

it('SH2: at most four hashes run at once, and a failed one gives its place up', async () => {
	const results = await Promise.allSettled([
		...Array.from({ length: 6 }, () => verifyPassword('hashed', 'broken')),
		...Array.from({ length: 6 }, () => verifyPassword('hashed', 'a password')),
		...Array.from({ length: 6 }, () => hashPassword('twelve chars'))
	]);
	expect(jobs.most).toBe(4);
	expect(jobs.running).toBe(0);
	expect(results.filter((result) => result.status === 'rejected')).toHaveLength(6);
	expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(12);
});

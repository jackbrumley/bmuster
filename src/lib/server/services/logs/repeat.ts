import { serverLog } from './server-log.ts';

/**
 * Runs a job again and again for as long as the server runs. A job that throws is logged and tried
 * again next time: an error nobody catches in a timer would end the whole server
 * (SPEC-ADMIN-SAFETY part 14).
 */
export function repeat(name: string, everyMs: number, job: () => void): void {
	setInterval(() => {
		try {
			job();
		} catch (error) {
			serverLog('error', 'server', `${name} failed and will be tried again: ${String(error)}`);
		}
	}, everyMs).unref();
}

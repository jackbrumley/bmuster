import { database } from '#lib/server/database/app-database.ts';
import {
	addressActivity,
	type AddressChange
} from '#lib/server/services/security/address-rules.ts';

/** What the page shows after a change, or why there was none. */
export function addressReply(change: AddressChange, now: number): Response {
	return change.kind === 'changed'
		? Response.json(addressActivity(database, now))
		: Response.json({ message: change.message }, { status: change.status });
}

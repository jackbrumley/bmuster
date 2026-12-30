import { asc, eq, isNull } from 'drizzle-orm';
import type { MachineAddress } from '#lib/domain/machines/machine-address.ts';
import type { Queryable } from '../../database/connection.ts';
import { machines } from '../../database/schema.ts';

/** The address every machine here uses for this server (SPEC-ADMIN-SAFETY part 9), by name. */
export function machineAddresses(database: Queryable): MachineAddress[] {
	return database
		.select({ name: machines.name, host: machines.connectedHost })
		.from(machines)
		.where(isNull(machines.removedAt))
		.orderBy(asc(machines.name))
		.all();
}

/** The address one machine uses, or null until its next live connection. */
export function connectedHost(database: Queryable, machineId: string): string | null {
	return (
		database
			.select({ host: machines.connectedHost })
			.from(machines)
			.where(eq(machines.id, machineId))
			.get()?.host ?? null
	);
}

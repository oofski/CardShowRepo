import { addresses, type Database, type Transaction, USER_LOCK, users } from '@app/db';
import { and, eq, isNull, sql } from 'drizzle-orm';

type Reader = Pick<Database, 'select'>;

export interface Address {
  name: string;
  line1: string;
  line2: string | null;
  city: string;
  region: string;
  postalCode: string;
}

/** The present one. */
export async function findAddress(
  db: Reader,
  userId: string,
): Promise<(Address & { id: string }) | undefined> {
  const [address] = await db
    .select({
      id: addresses.id,
      name: addresses.name,
      line1: addresses.line1,
      line2: addresses.line2,
      city: addresses.city,
      region: addresses.region,
      postalCode: addresses.postalCode,
    })
    .from(addresses)
    .where(and(eq(addresses.userId, userId), isNull(addresses.replacedAt)));
  return address;
}

/**
 * Always a new row, because a sale keeps the address that it was made with. The user is locked, or two requests
 * at once would both add one, and Postgres would write the second into its log.
 */
export async function saveAddress(
  tx: Transaction,
  userId: string,
  address: Address,
): Promise<void> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for(USER_LOCK);
  await tx
    .update(addresses)
    .set({ replacedAt: sql`now()` })
    .where(and(eq(addresses.userId, userId), isNull(addresses.replacedAt)));
  await tx.insert(addresses).values({ userId, ...address });
}

import {
  createDatabase,
  sellerAccounts,
  type Transaction,
  updateVerificationLevel,
  USER_LOCK,
  users,
  withTransaction,
  writeAudit,
} from '@app/db';
import { ProviderUnavailableError } from '@app/providers';
import { and, eq, sql } from 'drizzle-orm';
import type { Pool } from 'pg';

import type { PaymentDependencies } from './dependencies.ts';

export type SellerRow = typeof sellerAccounts.$inferSelect;

/** Copies whether we can pay a seller, and with it the level of the owner. */
export function syncPayouts(
  { pool, payments }: PaymentDependencies,
  sellerId: string,
): Promise<void> {
  return untilWritten(pool, sellerId, async (seen) => {
    if (seen.providerAccountId === null) return true;
    const { enabled, need } = await payments.readSellerAccount(seen.providerAccountId);
    return withTransaction(pool, async (tx) => {
      // The owner before the seller. An admin who suspends the owner has that lock already, and could wait for
      // this one.
      const isOwner = eq(users.id, seen.ownerUserId);
      await tx.select({ id: users.id }).from(users).where(isOwner).for(USER_LOCK);
      const seller = await lockUnchanged(tx, seen);
      if (seller === undefined) return false;
      if (seller.payoutsEnabled === enabled && seller.payoutsNeed === need) return true;
      await tx
        .update(sellerAccounts)
        .set({ payoutsEnabled: enabled, payoutsNeed: need })
        .where(eq(sellerAccounts.id, sellerId));
      await writeAudit(tx, {
        actorId: null,
        action: 'seller.payouts_changed',
        entity: 'seller_account',
        entityId: sellerId,
        before: { payoutsEnabled: seller.payoutsEnabled, payoutsNeed: seller.payoutsNeed },
        after: { payoutsEnabled: enabled, payoutsNeed: need },
      });
      await updateVerificationLevel(tx, seller.ownerUserId, null);
      return true;
    });
  });
}

/** Far more than ever ask about one seller at the same moment. */
const TRIES = 20;

/**
 * Asks the provider about a seller and writes down the answer. Two of these can run at once, and the older
 * answer can come last. So whoever finds that another one has written meanwhile asks again.
 *
 * @param work gives false when it has to look again, for example because lockUnchanged() found nothing.
 */
export async function untilWritten(
  pool: Pool,
  sellerId: string,
  work: (seen: SellerRow) => Promise<boolean>,
): Promise<void> {
  const db = createDatabase(pool);
  for (let tries = 0; tries < TRIES; tries += 1) {
    const [seen] = await db.select().from(sellerAccounts).where(eq(sellerAccounts.id, sellerId));
    if (seen === undefined) throw new Error('There is no such seller');
    if (await work(seen)) return;
  }
  throw new ProviderUnavailableError(
    'Stripe',
    new Error('Too many asked about this seller at once'),
  );
}

/** Locks the seller for a new answer of the provider. undefined = another answer was written since. */
export async function lockUnchanged(
  tx: Transaction,
  { id, providerVersion }: SellerRow,
): Promise<SellerRow | undefined> {
  const [seller] = await tx
    .update(sellerAccounts)
    .set({ providerVersion: providerVersion + 1, providerCheckedAt: sql`now()` })
    .where(and(eq(sellerAccounts.id, id), eq(sellerAccounts.providerVersion, providerVersion)))
    .returning();
  return seller;
}

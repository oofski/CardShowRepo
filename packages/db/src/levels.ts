import { businessConfig } from '@app/config';
import { verificationLevel } from '@app/domain';
import { and, eq } from 'drizzle-orm';

import { writeAudit } from './audit.ts';
import type { Transaction } from './pool.ts';
import { sales, sellerAccounts, users } from './schema/index.ts';

/**
 * Makes changes to one user wait for each other. A plain FOR UPDATE would also block every new row that
 * refers to the user, such as an audit entry, and two admins who change each other would deadlock.
 */
export const USER_LOCK = 'no key update';

/**
 * Works out the level again from what is known about the user. Call it in the same transaction as any
 * change to those facts: confirmed contact details, payouts, or an admin's decision.
 */
export async function updateVerificationLevel(
  tx: Transaction,
  userId: string,
  actorId: string | null,
): Promise<typeof users.$inferSelect> {
  const [user] = await tx.select().from(users).where(eq(users.id, userId)).for(USER_LOCK);
  if (user === undefined) throw new Error('There is no such user');
  const [seller] = await tx
    .select({ id: sellerAccounts.id, payoutsEnabled: sellerAccounts.payoutsEnabled })
    .from(sellerAccounts)
    .where(eq(sellerAccounts.ownerUserId, userId));
  const level = verificationLevel(
    {
      emailConfirmed: user.emailConfirmedAt !== null,
      phoneConfirmed: user.phoneConfirmedAt !== null,
      payoutsEnabled: seller?.payoutsEnabled ?? false,
      trustedByAdmin: user.trustedAt !== null,
      completedSales: await countCompletedSales(tx, seller?.id),
    },
    businessConfig.trustedLevel,
  );
  if (level === user.verificationLevel) return user;
  const [updated] = await tx
    .update(users)
    .set({ verificationLevel: level })
    .where(eq(users.id, userId))
    .returning();
  if (updated === undefined) throw new Error('The level was not saved');
  await writeAudit(tx, {
    actorId,
    action: 'user.level_changed',
    entity: 'user',
    entityId: userId,
    before: { verificationLevel: user.verificationLevel },
    after: { verificationLevel: level },
  });
  return updated;
}

/** Only online ones: a seller can type in any number of sales at a booth (D25). */
async function countCompletedSales(tx: Transaction, sellerId: string | undefined): Promise<number> {
  if (sellerId === undefined || businessConfig.trustedLevel.completedSales === null) return 0;
  const isCompleted = and(eq(sales.channel, 'online'), eq(sales.state, 'completed'));
  return tx.$count(sales, and(eq(sales.sellerId, sellerId), isCompleted));
}

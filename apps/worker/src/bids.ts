import {
  bids,
  isBidPublic,
  isBidShown,
  items,
  type QueueWorker,
  tell,
  type Transaction,
  users,
  withTransaction,
} from '@app/db';
import { and, asc, countDistinct, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Pool } from 'pg';

import type { NewsJobDependencies } from './worker.ts';

/** bids.tell. */
export async function registerBidJobs(
  worker: QueueWorker,
  { pool }: NewsJobDependencies,
): Promise<void> {
  await worker.handle('bids.tell', (_payload, signal) => tellSellers(pool, signal));
  await worker.schedule('bids.tell', '*/5 * * * *');
}

/** Each batch is a transaction, so that nobody waits long for a bid. */
export async function tellSellers(pool: Pool, signal: AbortSignal): Promise<void> {
  while (!signal.aborted && (await withTransaction(pool, (tx) => tellOfShown(tx, 500))) > 0);
}

/**
 * Tells the sellers who have what is bid on, but not before everyone sees the bid: the moment of the news would
 * tell when it was made. Everyone in the team is told but the bidder. When their colleagues heard nothing, they
 * would know who it was.
 *
 * It counts what their list shows, also a bid that has ended since the full hour. A lower number would say that one
 * of them is over. 0 = nothing is left.
 */
async function tellOfShown(tx: Transaction, limit: number): Promise<number> {
  const shown = await tx
    .select({ id: bids.id })
    .from(bids)
    .where(and(isBidShown, isNull(bids.toldAt)))
    .orderBy(asc(bids.id))
    .limit(limit)
    .for('update', { skipLocked: true });
  const isThese = inArray(
    bids.id,
    shown.map(({ id }) => id),
  );
  await tx
    .update(bids)
    .set({ toldAt: sql`now()` })
    .where(isThese);
  const isForIt = or(
    and(eq(items.cardId, bids.cardId), eq(items.grader, bids.grader), eq(items.grade, bids.grade)),
    eq(items.sealedProductId, bids.sealedProductId),
  );
  const found = await tx
    .select({ sellerId: items.sellerId, buyerId: bids.buyerId, bids: countDistinct(bids.id) })
    .from(bids)
    .innerJoin(items, and(isForIt, inArray(items.saleState, ['available', 'reserved'])))
    .innerJoin(users, eq(users.id, bids.buyerId))
    .where(and(isThese, isBidPublic(users.status)))
    .groupBy(items.sellerId, bids.buyerId);
  await tell(
    tx,
    found.map(({ sellerId, buyerId, bids: newBids }) => ({
      kind: 'bid_received',
      to: 'seller',
      sellerId,
      groupId: sellerId,
      refId: sellerId,
      count: newBids,
      by: buyerId,
      butNot: buyerId,
    })),
  );
  return shown.length;
}

import { blocks, sellerAccounts, threads, type Transaction, users } from '@app/db';
import { and, eq, or, sql } from 'drizzle-orm';

import { HttpError } from './errors.ts';

/**
 * Makes a new offer or message and a new block between two people wait for each other. Otherwise an offer
 * could slip in while the other person blocks. Take it before any other lock.
 *
 * @param mode shared: many offers at once are fine. exclusive: for the block itself.
 */
export async function lockPair(
  tx: Transaction,
  a: string,
  b: string,
  mode: 'shared' | 'exclusive',
): Promise<void> {
  const pair = [a, b].toSorted().join(' ');
  const lock = mode === 'shared' ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock';
  await tx.execute(sql`select ${sql.raw(lock)}(hashtextextended(${pair}, 0))`);
}

/**
 * Whether a buyer and a seller may have anything to do with each other. The owner stands for the seller. The
 * answer is the same for a block from either side and for someone who is suspended, so nobody learns which.
 */
export async function refuseIfClosed(
  tx: Transaction,
  buyerId: string,
  sellerId: string,
): Promise<void> {
  const [seller] = await tx
    .select({ ownerId: sellerAccounts.ownerUserId })
    .from(sellerAccounts)
    .where(eq(sellerAccounts.id, sellerId));
  if (seller === undefined) throw new Error('There is no such seller');
  const { ownerId } = seller;
  await lockPair(tx, buyerId, ownerId, 'shared');
  const isBlocked = or(
    and(eq(blocks.blockerId, buyerId), eq(blocks.blockedId, ownerId)),
    and(eq(blocks.blockerId, ownerId), eq(blocks.blockedId, buyerId)),
  );
  const isSuspended = and(
    or(eq(users.id, buyerId), eq(users.id, ownerId)),
    eq(users.status, 'suspended'),
  );
  if ((await tx.$count(blocks, isBlocked)) > 0 || (await tx.$count(users, isSuspended)) > 0) {
    throw new HttpError(409, 'contact_closed', 'You cannot write or make offers here');
  }
}

/** The conversation of a buyer about an item. An offer opens it too, so that the seller can answer in words. */
export async function openThread(
  tx: Transaction,
  thread: { itemId: string; sellerId: string; buyerId: string; about: string },
): Promise<string> {
  const [opened] = await tx
    .insert(threads)
    .values(thread)
    .onConflictDoNothing()
    .returning({ id: threads.id });
  if (opened !== undefined) return opened.id;
  const [known] = await tx
    .select({ id: threads.id })
    .from(threads)
    .where(and(eq(threads.itemId, thread.itemId), eq(threads.buyerId, thread.buyerId)));
  if (known === undefined) throw new Error('The conversation was not saved');
  return known.id;
}

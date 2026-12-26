import {
  blocks,
  endOffers,
  items,
  lockItems,
  offers,
  sellerAccounts,
  threads,
  type Transaction,
  users,
  writeAudit,
} from '@app/db';
import { mayAnswer } from '@app/domain';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { HttpError } from './errors.ts';

/** The two people of a conversation. The owner stands for the seller. */
export const buyers = alias(users, 'buyer');
export const owners = alias(users, 'owner');

type PersonId = typeof buyers.id | typeof owners.id;

/**
 * Whether one of the two has blocked the other, for a query with both. Not with "exists": for a seller with
 * many conversations Postgres then reads all blocks there are, and not only these.
 */
export const hasBlocked = (blocker: PersonId, blocked: PersonId) => sql<boolean>`coalesce(
  (select true from app.blocks where blocker_id = ${blocker} and blocked_id = ${blocked}), false)`;

/**
 * Whether the two can no longer write or make offers to each other, for a query with both. A block from
 * either side and someone who is suspended give the same answer, so nobody learns which it is.
 */
export const isClosed = sql<boolean>`(${buyers.status} = 'suspended' or ${owners.status} = 'suspended'
  or ${hasBlocked(buyers.id, owners.id)} or ${hasBlocked(owners.id, buyers.id)})`;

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

/** Every new message and offer goes through here first. It waits for a block that is being made. */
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
  await lockPair(tx, buyerId, seller.ownerId, 'shared');
  const [contact] = await tx
    .select({ isClosed })
    .from(owners)
    .innerJoin(buyers, eq(buyers.id, buyerId))
    .where(eq(owners.id, seller.ownerId));
  if (contact === undefined) throw new Error('There is no such buyer');
  if (contact.isClosed) {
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

/**
 * Blocks someone, and closes the open offers between the two. Either of them can be the seller, or both. A
 * hold stays, or a block would be a way out of a deal (D26).
 *
 * @param actorId who pressed the button. Staff block for the owner.
 */
export async function blockPerson(
  tx: Transaction,
  { actorId, blockerId, blockedId }: { actorId: string; blockerId: string; blockedId: string },
): Promise<{ block: typeof blocks.$inferSelect; isNew: boolean }> {
  await lockPair(tx, blockerId, blockedId, 'exclusive');
  const [known] = await tx
    .select()
    .from(blocks)
    .where(and(eq(blocks.blockerId, blockerId), eq(blocks.blockedId, blockedId)));
  if (known !== undefined) return { block: known, isNew: false };
  const [block] = await tx.insert(blocks).values({ blockerId, blockedId }).returning();
  if (block === undefined) throw new Error('The block was not saved');
  await writeAudit(tx, {
    actorId,
    action: 'block.added',
    entity: 'block',
    entityId: block.id,
    after: { blockerId, blockedId },
  });

  const findOpen = () =>
    tx
      .select({
        id: offers.id,
        itemId: offers.itemId,
        buyerId: offers.buyerId,
        madeBy: offers.madeBy,
      })
      .from(offers)
      .innerJoin(sellerAccounts, eq(sellerAccounts.id, offers.sellerId))
      .where(
        and(
          eq(offers.status, 'open'),
          or(
            and(eq(offers.buyerId, blockerId), eq(sellerAccounts.ownerUserId, blockedId)),
            and(eq(offers.buyerId, blockedId), eq(sellerAccounts.ownerUserId, blockerId)),
          ),
        ),
      );
  const itemIds = (await findOpen()).map((offer) => offer.itemId);
  await lockItems(tx, inArray(items.id, itemIds));
  const open = await findOpen(); // again: until the lock, one could be accepted or countered
  for (const event of ['withdrawn', 'declined'] as const) {
    const ended = open.filter(({ buyerId, madeBy }) =>
      mayAnswer(event, madeBy, buyerId === blockerId ? 'buyer' : 'seller'),
    );
    const offerIds = ended.map((offer) => offer.id);
    await endOffers(tx, actorId, inArray(offers.id, offerIds), { status: event });
  }
  return { block, isNew: true };
}

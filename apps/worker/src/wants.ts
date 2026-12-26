import {
  follows,
  items,
  listings,
  mayHearOf,
  type QueueWorker,
  rememberMatches,
  tell,
  type Transaction,
  withTransaction,
} from '@app/db';
import type { News } from '@app/domain';
import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Pool } from 'pg';

import type { NewsJobDependencies } from './worker.ts';

/** listings.changed. */
export async function registerWantJobs(
  worker: QueueWorker,
  { pool }: NewsJobDependencies,
): Promise<void> {
  await worker.handle('listings.changed', ({ itemIds }) => tellOfListings(pool, itemIds), 2);
}

/** For each a transaction of its own, so that nobody waits long for the news of someone else. */
const ITEMS_AT_ONCE = 100;

/**
 * Tells everyone who looks for these items, and those who follow one that is cheaper now. It can run again at any
 * time: want_matches and follows say what was told already.
 */
export async function tellOfListings(pool: Pool, itemIds: readonly string[]): Promise<void> {
  const all = [...new Set(itemIds)].toSorted();
  for (let start = 0; start < all.length; start += ITEMS_AT_ONCE) {
    const some = all.slice(start, start + ITEMS_AT_ONCE);
    await withTransaction(pool, async (tx) => {
      const matches = await rememberMatches(tx, inArray(items.id, some));
      const cheaper = await lowerPrices(tx, some);
      await tell(tx, [...newsOfMatches(matches), ...newsOfPrices(cheaper)]);
    });
  }
}

interface Found {
  userId: string;
  itemId: string;
}

/** All wants of a person are one piece of news. Two of them can be for the same item. */
function newsOfMatches(matches: readonly Found[]): News[] {
  return [...Map.groupBy(matches, ({ userId }) => userId)].flatMap(([userId, found]) => {
    const itemIds = [...new Set(found.map(({ itemId }) => itemId))];
    const [refId] = itemIds;
    if (refId === undefined) return [];
    const count = itemIds.length;
    return { kind: 'want_offered', groupId: userId, refId, count, by: null, to: 'person', userId };
  });
}

const newsOfPrices = (cheaper: readonly Found[]): News[] =>
  cheaper.map(({ userId, itemId }) => ({
    kind: 'item_cheaper',
    groupId: itemId,
    refId: itemId,
    by: null,
    to: 'person',
    userId,
  }));

/** With another name, because "for update of" takes none with a schema. */
const followed = alias(follows, 'followed');

/** Only a price below all that they knew is news, so nobody calls people by raising and lowering it. */
async function lowerPrices(tx: Transaction, itemIds: readonly string[]): Promise<Found[]> {
  const cheaper = await tx
    .select({
      id: followed.id,
      userId: followed.userId,
      itemId: listings.itemId,
      priceCents: listings.priceCents, // the public one: a teaser has none
    })
    .from(followed)
    .innerJoin(listings, eq(listings.itemId, followed.itemId))
    .where(
      and(
        inArray(followed.itemId, [...itemIds]),
        isNotNull(listings.priceCents),
        or(isNull(followed.lowPriceCents), lt(listings.priceCents, followed.lowPriceCents)),
        mayHearOf(followed.userId, listings.sellerId),
      ),
    )
    .orderBy(asc(followed.id))
    .for('update', { of: followed });
  if (cheaper.length === 0) return [];
  const [ids, prices] = [cheaper.map(({ id }) => id), cheaper.map((row) => row.priceCents)];
  await tx.execute(sql`
    update ${follows} set low_price_cents = known.price, updated_at = now()
    from unnest(${sql.param(ids)}::uuid[], ${sql.param(prices)}::int[]) as known (id, price)
    where follows.id = known.id`);
  return cheaper;
}

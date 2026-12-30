import {
  cards,
  createDatabase,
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
import { and, asc, eq, inArray, isNotNull, isNull, lt, ne, or, type SQL, sql } from 'drizzle-orm';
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

/**
 * Tells everyone who looks for these items, and those who follow one that is for sale or cheaper now. It can run again
 * at any time: want_matches and follows say what was told already.
 */
export async function tellOfListings(pool: Pool, itemIds: readonly string[]): Promise<void> {
  for (const some of await divide(pool, itemIds)) {
    await withTransaction(pool, async (tx) => {
      const matches = await rememberMatches(tx, inArray(items.id, some));
      await tell(tx, [...newsOfMatches(matches), ...(await newsOfFollowed(tx, some))]);
    });
  }
}

const ITEMS_AT_ONCE = 100;
/** Added up over the items. It takes about a second to tell so many. */
const PEOPLE_AT_ONCE = 20_000;

/**
 * The items of each transaction. Thousands can look for one card, and a hundred copies of it were too much for
 * one statement: it failed again and again, and nobody was told.
 */
async function divide(pool: Pool, itemIds: readonly string[]): Promise<string[][]> {
  const found = await createDatabase(pool)
    .select({
      id: items.id,
      // At most. Which of them an item fits is only known after the work.
      people: sql<number>`(
        (select count(*) from app.want_items where product_key = cards.identity_key)
        + (select count(*) from app.follows where item_id = items.id))::int`,
    })
    .from(items)
    .leftJoin(cards, eq(cards.id, items.cardId))
    .where(inArray(items.id, [...itemIds]))
    .orderBy(asc(items.id));
  const steps: string[][] = [];
  let step: string[] = [];
  let sum = 0;
  for (const { id, people } of found) {
    if (step.length === 0 || step.length === ITEMS_AT_ONCE || sum + people > PEOPLE_AT_ONCE) {
      step = [];
      steps.push(step);
      sum = 0;
    }
    step.push(id);
    sum += people;
  }
  return steps;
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

/** With another name, because "for update of" takes none with a schema. */
const followed = alias(follows, 'followed');

/**
 * What is new for those who follow an item. Whoever has followed a teaser hears once that it is for sale. Besides that,
 * only a price below all that they knew is news. So nobody calls people by changing an item back and forth.
 */
const findChanges = (tx: Transaction, which: SQL) =>
  tx
    .select({
      id: followed.id,
      userId: followed.userId,
      itemId: listings.itemId,
      priceCents: listings.priceCents,
      wasTeaser: followed.knownAsTeaser,
    })
    .from(followed)
    .innerJoin(listings, eq(listings.itemId, followed.itemId))
    .innerJoin(items, eq(items.id, followed.itemId))
    .where(
      and(
        which,
        ne(items.visibility, 'teaser'),
        or(
          followed.knownAsTeaser,
          and(isNotNull(listings.priceCents), isNull(followed.lowPriceCents)),
          lt(listings.priceCents, followed.lowPriceCents),
        ),
        mayHearOf(followed.userId, listings.sellerId),
      ),
    )
    .orderBy(asc(followed.id));

/** Tells followers that a teaser is for sale, at whatever price, or that an item is cheaper. Never both at once. */
async function newsOfFollowed(tx: Transaction, itemIds: readonly string[]): Promise<News[]> {
  const isOne = inArray(followed.itemId, [...itemIds]);
  const locked = await findChanges(tx, isOne).for('update', { of: followed });
  if (locked.length === 0) return [];
  // Once more, now that no other job can tell them: this one can have waited while the item changed.
  const lockedIds = sql.param(locked.map(({ id }) => id));
  const changes = await findChanges(tx, sql`${followed.id} = any(${lockedIds}::uuid[])`);
  const [ids, prices] = [changes.map((one) => one.id), changes.map((one) => one.priceCents)];
  // Each of these prices is the first or the lowest: whoever waits for a teaser knows none. Only somebody who knows none
  // gets a first price, and never a second one. Whoever knows one without a first price has lost it (0023), and that of
  // another card is no first price of the one that they followed.
  await tx.execute(sql`
    update ${follows} set updated_at = now(), known_as_teaser = false, low_price_cents = present.price,
      first_price_cents = case when follows.low_price_cents is null and not follows.known_as_other
        then coalesce(follows.first_price_cents, present.price) else follows.first_price_cents end
    from unnest(${sql.param(ids)}::uuid[], ${sql.param(prices)}::int[]) as present (id, price)
    where follows.id = present.id`);
  return changes.map(({ userId, itemId, wasTeaser }) => ({
    kind: wasTeaser ? 'item_for_sale' : 'item_cheaper',
    groupId: itemId,
    refId: itemId,
    by: null,
    to: 'person',
    userId,
  }));
}

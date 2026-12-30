import { isSamePlayer } from '@app/domain';
import { and, type Column, eq, isNotNull, isNull, lte, or, type SQL, sql } from 'drizzle-orm';

import { saleStateNow } from './deals.ts';
import type { Database, Transaction } from './pool.ts';
import { cards, items, listings, wantItems, wantMatches } from './schema/index.ts';

/**
 * Whether someone may hear of what a seller has, for a query with both and more than one table. Not of a seller
 * that they work for or have blocked. They do when the seller has blocked them: the silence would tell (D26).
 *
 * Not with "exists": Postgres then can put every reader together with every seller first.
 */
export const mayHearOf = (userId: Column, sellerId: Column): SQL => sql`coalesce((
  select true from app.seller_accounts account
  join app.users owner on owner.id = account.owner_user_id and owner.status = 'active'
  join app.users reader on reader.id = ${userId} and reader.status = 'active'
  where account.id = ${sellerId}
    and not exists (select from app.blocks where blocker_id = reader.id and blocked_id = owner.id)
    and not exists (select from app.seller_members member
      where member.seller_id = account.id and member.user_id = reader.id)), false)`;

/**
 * What everyone can see now and someone looks for, one row for each want and item. The lists and the job both use
 * it, so they never disagree. The price is the public one: a teaser has none.
 *
 * It does not compare the players. The number of a card is enough to find it, and a mistake in one would announce
 * the card of somebody else: see isSamePlayer().
 *
 * @param mayHear only for whoever has asked mayHearOf() for each of the sellers in `which` before. It takes as long as all
 * the rest, and there are many items of few sellers.
 */
export const offeredItems = (
  db: Pick<Database, 'select'>,
  which: SQL | undefined,
  mayHear: SQL | undefined = mayHearOf(wantItems.userId, listings.sellerId),
) =>
  db
    .select({
      // A name that no other table has: Drizzle writes it without the table.
      wantId: sql<string>`${wantItems.id}`.as('offered_want_id'),
      userId: wantItems.userId,
      wantedPlayer: sql<string>`${wantItems.card} ->> 'player'`.as('wanted_player'),
      itemId: listings.itemId,
      sellerId: sql<string>`${listings.sellerId}`.as('offered_seller_id'),
      player: cards.player,
      priceCents: listings.priceCents,
      maxPriceCents: wantItems.maxPriceCents,
      // Since when they could know of it if nobody has told them. Never from before they looked for it at this
      // price: that would tell how long the item has been listed (D21).
      since: sql<Date>`greatest(${listings.listedAt}, ${wantItems.updatedAt})`.as('offered_since'),
    })
    .from(wantItems)
    .innerJoin(cards, and(eq(cards.identityKey, wantItems.productKey), isNull(cards.sellerId)))
    .innerJoin(items, eq(items.cardId, cards.id))
    .innerJoin(listings, eq(listings.itemId, items.id))
    .where(
      and(
        which,
        eq(saleStateNow, 'available'),
        or(isNull(wantItems.maxPriceCents), lte(listings.priceCents, wantItems.maxPriceCents)),
        or(
          eq(wantItems.copy, 'any'),
          and(eq(wantItems.copy, 'raw'), isNull(items.grader)),
          and(
            eq(wantItems.copy, 'slab'),
            isNotNull(items.grader),
            or(isNull(wantItems.grader), eq(wantItems.grader, items.grader)),
            or(isNull(wantItems.grade), eq(wantItems.grade, items.grade)),
          ),
        ),
        mayHear,
      ),
    )
    .as('offered');

/**
 * Writes down what these wants or these listings have for each other, and gives back what is new. Whoever adds a
 * want reads it in the answer, and the job of a listing tells it. Each item once for each want, for good.
 *
 * It locks no item: it can be about hundreds of them, and nobody could sell them meanwhile.
 */
export async function rememberMatches(
  tx: Transaction,
  which: SQL | undefined,
): Promise<{ userId: string; itemId: string }[]> {
  const offered = await tx.select().from(offeredItems(tx, which));
  const byPlayers = Map.groupBy(offered, (row) => `${row.player}|${row.wantedPlayer}`);
  const found = [...byPlayers.values()]
    .filter((rows) => rows.some((row) => isSamePlayer(row, { player: row.wantedPlayer })))
    .flat();
  if (found.length === 0) return [];

  // Someone can delete a want at this moment, and a row that points to it would fail.
  const wanted = [...new Set(found.map((row) => row.wantId))];
  const wants = await tx
    .select({ id: wantItems.id, userId: wantItems.userId })
    .from(wantItems)
    .where(sql`${wantItems.id} = any(${sql.param(wanted)}::uuid[])`)
    .orderBy(wantItems.id)
    .for('key share');
  const userOf = new Map(wants.map(({ id, userId }) => [id, userId]));
  const kept = found.filter((row) => userOf.has(row.wantId));
  // As two lists, because there can be more than Postgres takes as single values.
  const [wantIds, itemIds] = [kept.map((row) => row.wantId), kept.map((row) => row.itemId)];
  const { rows } = await tx.execute<{ want_id: string; item_id: string }>(sql`
    insert into ${wantMatches} (want_id, item_id)
    select * from unnest(${sql.param(wantIds)}::uuid[], ${sql.param(itemIds)}::uuid[]) as found (want_id, item_id)
    order by want_id, item_id
    on conflict do nothing returning want_id, item_id`);
  return rows.flatMap(({ want_id: wantId, item_id: itemId }) => {
    const userId = userOf.get(wantId);
    return userId === undefined ? [] : [{ userId, itemId }];
  });
}

import {
  cards,
  closeOffers,
  type Database,
  items,
  offers,
  sealedProducts,
  type Transaction,
} from '@app/db';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';

import { describeBox, describeCard } from './catalog.ts';

/**
 * What an item is, in words, for an offer or a conversation about it. Those outlive the listing, so they
 * keep it. Without the number of the certificate, as in every list (D21). undefined = nobody knows yet.
 */
export async function loadTitle(
  db: Pick<Database, 'select'>,
  itemId: string,
): Promise<string | undefined> {
  const [found] = await db
    .select({ item: items, card: cards, box: sealedProducts })
    .from(items)
    .leftJoin(cards, eq(cards.id, items.cardId))
    .leftJoin(sealedProducts, eq(sealedProducts.id, items.sealedProductId))
    .where(eq(items.id, itemId));
  if (found === undefined) return undefined;
  const { item, card, box } = found;
  if (box !== null) return describeBox(box);
  if (card === null) return undefined;
  return [describeCard(card), item.serial, item.grader, item.grade]
    .filter((part) => part !== null)
    .join(' ');
}

/**
 * Closes the open offers that do not fit their item any more. Call it after a change of an item, in the same
 * transaction. A buyer must not get another card than the one they made an offer for, and must not pay more
 * than the item costs now. A higher price closes nothing.
 */
export async function closeUnfitOffers(
  tx: Transaction,
  actorId: string,
  itemIds: readonly string[],
): Promise<void> {
  const open = and(eq(offers.status, 'open'), inArray(offers.itemId, [...itemIds]));
  const affected = await tx.selectDistinct({ itemId: offers.itemId }).from(offers).where(open);
  for (const { itemId } of affected) {
    const ofItem = eq(offers.itemId, itemId);
    const title = await loadTitle(tx, itemId);
    await closeOffers(tx, actorId, and(ofItem, ne(offers.itemTitle, title ?? '')), 'item_changed');
    const isUnfit = (condition: string) =>
      and(
        ofItem,
        sql`exists (select from app.items i where i.id = ${itemId} and ${sql.raw(condition)})`,
      );
    await closeOffers(tx, actorId, isUnfit(`i.visibility in ('private', 'teaser')`), 'unavailable');
    await closeOffers(
      tx,
      actorId,
      and(eq(offers.channel, 'online'), isUnfit(`(i.visibility <> 'live' or not i.ships)`)),
      'unavailable',
    );
    await closeOffers(tx, actorId, isUnfit('offers.amount_cents > i.price_cents'), 'price_lowered');
  }
}

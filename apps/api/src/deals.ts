import {
  allowsOffers,
  cards,
  closeOffers,
  type Database,
  follows,
  items,
  itemWatchers,
  offers,
  sealedProducts,
  type Transaction,
} from '@app/db';
import { and, asc, eq, inArray, type SQL, sql } from 'drizzle-orm';

import { describeBox, describeCard, isSameText, nameBox, nameCard } from './catalog.ts';

type Reader = Pick<Database, 'select'>;

interface Description {
  /**
   * What an item is, in words, for an offer or a conversation about it. Those outlive the listing, so they
   * keep it. Without the number of the certificate, as in every list (D21). Only for people, never compare it.
   */
  title: string;
  /** The same for a comparison. It was the title until the names of cards got another order (D45). */
  description: string;
  sport: string;
  /** Of the slab, for the comparison too. null = none, or nobody has typed it in. */
  certNumber: string | null;
}

/** What items are. One is missing when nobody knows yet. */
export async function describeItems(
  db: Reader,
  itemIds: readonly string[],
): Promise<Map<string, Description>> {
  const rows = await db
    .select({ item: items, card: cards, box: sealedProducts })
    .from(items)
    .leftJoin(cards, eq(cards.id, items.cardId))
    .leftJoin(sealedProducts, eq(sealedProducts.id, items.sealedProductId))
    .where(inArray(items.id, [...itemIds]));
  const found = new Map<string, Description>();
  for (const { item, card, box } of rows) {
    if (box !== null) {
      const [title, description] = [nameBox(box), describeBox(box)];
      found.set(item.id, { title, description, sport: box.sport, certNumber: null });
    }
    if (card === null) continue;
    const parts = [describeCard(card), item.serial, item.grader, item.grade];
    const description = parts.filter((part) => part !== null).join(' ');
    const { certNumber } = item;
    found.set(item.id, { title: nameCard(card, item), description, sport: card.sport, certNumber });
  }
  return found;
}

export async function describeItem(db: Reader, itemId: string): Promise<Description | undefined> {
  const [found] = (await describeItems(db, [itemId])).values(); // not by the id, which can be in capitals
  return found;
}

export const loadTitle = async (db: Reader, itemId: string): Promise<string | undefined> =>
  (await describeItem(db, itemId))?.title;

/**
 * Whether an item is still what it was. Capitals and accents are only spelling. The same card in another slab is another one,
 * and whoever only adds the number of the slab has the same one.
 */
const isSame = (was: Description, now: Description | undefined) =>
  was.sport === now?.sport &&
  isSameText(was.description, now.description) &&
  (was.certNumber === null || was.certNumber === now.certNumber);

/**
 * Ends what was about items that a change has made something else. The caller holds them.
 *
 * - The open offers. A buyer must not get another card than the one they made an offer for.
 * - The hearts, as far as others see them (D76): otherwise a seller could collect them with one card and show their number
 *   next to another one. They stay in the lists of the people, and nobody learns there that a private item has changed.
 *
 * @param before what the items were before the change. It is not compared with the titles of the offers,
 * because a checklist can have written the card in its own way since then, and that closes nothing.
 */
export async function closeMistaken(
  tx: Transaction,
  actorId: string,
  before: ReadonlyMap<string, Description>,
): Promise<void> {
  const now = await describeItems(tx, [...before.keys()]);
  const others = [...before].filter(([itemId, was]) => !isSame(was, now.get(itemId)));
  const itemIds = others.map(([itemId]) => itemId);
  if (itemIds.length === 0) return;
  // In the order of the job that tells of these items, or the two could wait for each other for good.
  const hearts = tx
    .select({ id: follows.id })
    .from(follows)
    .where(and(inArray(follows.itemId, itemIds), eq(follows.knownAsOther, false)))
    .orderBy(asc(follows.id))
    .for('update');
  await tx.update(follows).set({ knownAsOther: true }).where(inArray(follows.id, hearts));
  await tx.delete(itemWatchers).where(inArray(itemWatchers.itemId, itemIds));
  await closeOffers(tx, actorId, inArray(offers.itemId, itemIds), 'item_changed');
}

/**
 * Closes the open offers that do not fit how their items are sold any more. Call it after a change of them,
 * in the same transaction. A buyer must not pay more than the item costs now. A higher price closes nothing.
 *
 * An offer for a card that is only shown in a collection fits as long as that card takes offers. Its price is nobody's
 * business, because the card is not for sale.
 */
export async function closeUnfitOffers(
  tx: Transaction,
  actorId: string,
  itemIds: readonly string[],
): Promise<void> {
  // One statement for all items, because a seller can take down hundreds at once.
  const isUnfit = (condition: SQL) =>
    and(
      inArray(offers.itemId, [...itemIds]),
      sql`exists (select from app.items where items.id = offers.item_id and (${condition}))`,
    );
  const isUnavailable = sql`case when offers.in_collection then not ${allowsOffers(sql`items`)}
    else items.visibility in ('private', 'teaser')
      or (offers.channel = 'online' and (items.visibility <> 'live' or not items.ships)) end`;
  await closeOffers(tx, actorId, isUnfit(isUnavailable), 'unavailable');
  const isTooHigh = sql`not offers.in_collection and offers.amount_cents > items.price_cents`;
  await closeOffers(tx, actorId, isUnfit(isTooHigh), 'price_lowered');
}

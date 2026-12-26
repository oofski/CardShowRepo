import {
  dealNews,
  type ExpiredBecause,
  HOLD_NEWS,
  type News,
  type OfferEvent,
  type OfferState,
  type SaleState,
} from '@app/domain';
import { and, asc, eq, inArray, isNull, lte, type SQL, sql } from 'drizzle-orm';

import { writeAudit } from './audit.ts';
import { tell } from './news.ts';
import type { Transaction } from './pool.ts';
import { items, offers, reservations } from './schema/index.ts';

// Offers and holds end by the clock, and a job writes that down up to a minute later. So nothing may read
// their columns alone: a query uses the three below, and a change locks the item with lockItems().

/** The state of an offer at this moment. */
export const offerStatus = sql<OfferState>`case
  when ${offers.status} = 'open' and ${offers.expiresAt} <= now() then 'expired' else ${offers.status} end`;

/**
 * Whether an item is held at this moment, for a query with items. The name of the table is spelled out: in a
 * query with one table Drizzle writes only "id", which is the id of the hold in here.
 */
export const isHeld = sql<boolean>`(${items.saleState} = 'reserved' and exists (
  select from app.reservations hold where hold.item_id = items.id and hold.released_at is null
    and (hold.expires_at is null or hold.expires_at > now())))`;

/** The state of an item at this moment, for a query with items. */
export const saleStateNow = sql<SaleState>`case
  when ${items.saleState} = 'reserved' and not ${isHeld} then 'available' else ${items.saleState} end`;

/**
 * Locks items and gives them as they are now: what is over by the clock is over in the tables too.
 *
 * Whoever changes an item, its offers, its hold or its sale starts here. The offers have no lock of their
 * own. If someone locked an offer first, two people who accept at once would wait for each other for good.
 *
 * The order of all locks: two people (see contacts.ts in the API), the seller, items by id, the catalog,
 * cards, listings.
 */
export async function lockItems(
  tx: Transaction,
  where: SQL | undefined,
): Promise<(typeof items.$inferSelect)[]> {
  const read = () => tx.select().from(items).where(where).orderBy(asc(items.id)).for('update');
  const found = await read();
  const released = await settle(
    tx,
    found.map((item) => item.id),
  );
  return released ? read() : found;
}

export async function lockItem(tx: Transaction, itemId: string) {
  const [item] = await lockItems(tx, eq(items.id, itemId));
  return item;
}

/**
 * Writes down what is over by the clock, for a job. It skips an item that someone holds, so it never waits:
 * whoever holds the item writes it down, or the next run does. 0 = nothing is left.
 */
export async function settleDue(tx: Transaction, limit: number): Promise<number> {
  const due = await tx
    .select({ id: items.id })
    .from(items)
    .where(
      sql`${items.id} in (
        select item_id from app.offers where status = 'open' and expires_at <= now()
        union
        select item_id from app.reservations where released_at is null and expires_at <= now())`,
    )
    .orderBy(asc(items.id))
    .limit(limit)
    .for('update', { skipLocked: true });
  await settle(
    tx,
    due.map((item) => item.id),
  );
  return due.length;
}

/** Whether an item became free. The caller holds the items. */
async function settle(tx: Transaction, itemIds: string[]): Promise<boolean> {
  if (itemIds.length === 0) return false;
  await closeOffers(tx, null, and(inArray(offers.itemId, itemIds), isOver), 'time');
  const ended = await tx
    .update(reservations)
    .set({ releasedAt: sql`now()`, releaseReason: 'expired' })
    .where(
      and(
        inArray(reservations.itemId, itemIds),
        isNull(reservations.releasedAt),
        lte(reservations.expiresAt, sql`now()`),
      ),
    )
    .returning({ id: reservations.id, itemId: reservations.itemId });
  if (ended.length === 0) return false;
  const freed = ended.map((hold) => hold.itemId);
  await tx
    .update(items)
    .set({ saleState: 'available' })
    .where(and(inArray(items.id, freed), eq(items.saleState, 'reserved')));
  await writeAudit(
    tx,
    ended.map((hold) => ({
      actorId: null,
      action: 'item.released',
      entity: 'item' as const,
      entityId: hold.itemId,
      before: { saleState: 'reserved' },
      after: { saleState: 'available', reservationId: hold.id, reason: 'expired' },
    })),
  );
  await tellOfHolds(
    tx,
    ended.map((hold) => hold.id),
  );
  return true;
}

const isOver = lte(offers.expiresAt, sql`now()`);

/**
 * Lets open offers expire because of something else. The caller holds their items.
 *
 * @param soldTo who gets the item. An offer of theirs ends without news, or they would think that they lost it.
 */
export async function closeOffers(
  tx: Transaction,
  actorId: string | null,
  where: SQL | undefined,
  because: ExpiredBecause,
  soldTo: string | null = null,
): Promise<void> {
  await endOffers(tx, actorId, where, { status: 'expired', expiredBecause: because }, soldTo);
}

/** Ends open offers. The caller holds their items, and has checked that this side may do it. */
export async function endOffers(
  tx: Transaction,
  actorId: string | null,
  where: SQL | undefined,
  end: { status: OfferEvent; expiredBecause?: ExpiredBecause; sellerUserId?: string },
  soldTo: string | null = null,
): Promise<string[]> {
  const ended = await tx
    .update(offers)
    .set(end)
    .where(and(eq(offers.status, 'open'), where))
    .returning();
  await writeAudit(
    tx,
    ended.map(({ id }) => ({
      actorId,
      action: `offer.${end.status}`,
      entity: 'offer' as const,
      entityId: id,
      before: { status: 'open' },
      after: { ...end },
    })),
  );
  // Other locks can follow after this. That is safe: whoever writes news about this item has to hold it first.
  await tell(
    tx,
    ended.flatMap((offer) => (offer.buyerId === soldTo ? [] : newsOfEnd(offer, actorId))),
  );
  return ended.map(({ id }) => id);
}

/** None of one that was taken back, or countered: the counteroffer is news itself. */
function newsOfEnd(offer: typeof offers.$inferSelect, by: string | null): News[] {
  const about = { groupId: offer.itemId, refId: offer.id, by };
  switch (offer.status) {
    case 'accepted':
    case 'declined':
      return dealNews({ kind: `offer_${offer.status}`, ...about }, [offer.madeBy], offer);
    case 'expired':
      return dealNews({ kind: 'offer_ended', ...about }, ['buyer'], offer);
    case 'countered':
    case 'withdrawn':
    case 'open':
      return [];
  }
}

/**
 * Ends the hold of an item, and gives back whose it was. The caller holds the item and writes its new state:
 * free again, or sold.
 */
export async function endHold(
  tx: Transaction,
  itemId: string,
  reasonFor: (
    hold: typeof reservations.$inferSelect,
  ) => typeof reservations.$inferSelect.releaseReason,
): Promise<typeof reservations.$inferSelect | undefined> {
  const [hold] = await tx
    .select()
    .from(reservations)
    .where(and(eq(reservations.itemId, itemId), isNull(reservations.releasedAt)));
  if (hold === undefined) return undefined;
  const [ended] = await tx
    .update(reservations)
    .set({ releasedAt: sql`now()`, releaseReason: reasonFor(hold) })
    .where(eq(reservations.id, hold.id))
    .returning();
  // One without a time belongs to an online sale.
  if (hold.expiresAt !== null) await tellOfHolds(tx, [hold.id]);
  return ended;
}

async function tellOfHolds(tx: Transaction, holdIds: string[]): Promise<void> {
  const ended = await tx
    .select({ hold: reservations, sellerId: items.sellerId })
    .from(reservations)
    .innerJoin(items, eq(items.id, reservations.itemId))
    .where(inArray(reservations.id, holdIds));
  await tell(
    tx,
    ended.flatMap(({ hold: { itemId, offerId, buyerId, releaseReason }, sellerId }) => {
      const about = { kind: 'hold_ended', groupId: itemId, refId: offerId, by: null } as const;
      const sides = releaseReason === null ? [] : HOLD_NEWS[releaseReason];
      return dealNews(about, sides, { sellerId, buyerId });
    }),
  );
}

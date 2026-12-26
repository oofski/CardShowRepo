import { businessConfig } from '@app/config';
import {
  closeOffers,
  type Database,
  endHold,
  items,
  lockItem,
  offers,
  reservations,
  sales,
  sellerAccounts,
  shows,
  threads,
  type Transaction,
  users,
  writeAudit,
} from '@app/db';
import { type DealSide, saleStateAfter } from '@app/domain';
import { and, eq, isNotNull, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { loadThumbnails, type ViewDependencies } from './deal-views.ts';
import { describeItems } from './deals.ts';
import { badField, HttpError } from './errors.ts';
import { idFor } from './ids.ts';
import { noSuchItem } from './items.ts';
import { comesAfter, cutPage, microsecondsOf, type Page } from './pages.ts';

type Reader = Pick<Database, 'select'>;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export interface BoothSale {
  /** The id that the phone gives the sale. */
  clientId: string;
  priceCents: number;
  /** null = not at a show. */
  showId: string | null;
  offerId?: string | undefined;
  soldAt?: Date | undefined;
}

/**
 * Marks an item as sold at the booth. The buyer has paid and has left with the card, so a hold for someone
 * else does not stop it (D25). A phone that was offline can send the same sale again at any time. Then
 * nothing changes.
 */
export async function markSold(
  tx: Transaction,
  userId: string,
  itemId: string,
  { clientId, priceCents, showId, offerId, soldAt: typedTime }: BoothSale,
): Promise<{ saleId: string; isNew: boolean }> {
  const item = await lockItem(tx, itemId);
  if (item === undefined) throw noSuchItem();
  const saleId = idFor(item.id, clientId);
  if ((await tx.$count(sales, eq(sales.id, saleId))) > 0) return { saleId, isNew: false };

  const saleState = saleStateAfter(item.saleState, 'sold_at_booth');
  if (saleState === undefined) throw await alreadySold(tx, item.id);
  const soldAt = readSoldAt(typedTime);
  if (showId !== null) await refuseUnknownShow(tx, showId);
  const buyerId = offerId === undefined ? null : await findBuyer(tx, item.id, offerId);

  const hold = await endHold(tx, item.id, (held) =>
    held.buyerId === buyerId ? 'sold' : 'sold_to_other',
  );
  await closeOffers(tx, userId, eq(offers.itemId, item.id), 'sold');
  await tx.insert(sales).values({
    id: saleId,
    itemId: item.id,
    sellerId: item.sellerId,
    soldBy: userId,
    buyerId,
    offerId: offerId ?? null,
    showId,
    channel: 'booth',
    state: 'completed',
    paymentState: 'none',
    soldAt,
    completedAt: new Date(),
    priceCents,
  });
  await tx
    .update(items)
    .set({ saleState, version: item.version + 1 })
    .where(eq(items.id, item.id));
  await writeAudit(tx, {
    actorId: userId,
    action: 'item.sold',
    entity: 'item',
    entityId: item.id,
    before: { saleState: item.saleState },
    after: { saleState, saleId, priceCents, showId, offerId, reservationId: hold?.id },
  });
  return { saleId, isNew: true };
}

async function alreadySold(tx: Transaction, itemId: string): Promise<HttpError> {
  const [sale] = await tx.select({ id: sales.id }).from(sales).where(eq(sales.itemId, itemId));
  const details = sale && [{ path: '/saleId', issue: sale.id }];
  return new HttpError(409, 'already_sold', 'This item is sold already', details);
}

/** The clock of a phone can be ahead. */
function readSoldAt(typed: Date | undefined): Date {
  const now = Date.now();
  const soldAt = Math.min(typed?.getTime() ?? now, now);
  if (soldAt < now - businessConfig.boothSaleMostDaysAgo * DAY) {
    throw badField('/soldAt', 'too_old');
  }
  return new Date(soldAt);
}

/**
 * Any show will do. A booth does not have to be there any more: the seller can have left, and the show can
 * have moved or been cancelled, before a phone sends what it sold there.
 */
export async function refuseUnknownShow(tx: Transaction, showId: string): Promise<void> {
  if ((await tx.$count(shows, eq(shows.id, showId))) === 0) {
    throw new HttpError(409, 'no_such_show', 'There is no such show');
  }
}

/** The offer can be older than its hold: the buyer came late, and the item was still there. */
async function findBuyer(tx: Transaction, itemId: string, offerId: string): Promise<string> {
  const [offer] = await tx
    .select({ buyerId: offers.buyerId })
    .from(offers)
    .where(and(eq(offers.id, offerId), eq(offers.itemId, itemId), eq(offers.status, 'accepted')));
  if (offer === undefined) {
    throw new HttpError(409, 'no_such_offer', 'There is no accepted offer like this for the item');
  }
  return offer.buyerId;
}

const noSuchSale = () => new HttpError(404, 'not_found', 'There is no such sale');

const buyers = alias(users, 'buyer');
const owners = alias(users, 'owner');
const staff = alias(users, 'staff');

/** Sales, the newest first. Staff and buyers read them too, so nothing about costs belongs in here. */
export async function listSales(db: Reader, where: SQL | undefined, { after, limit }: Page) {
  const rows = await db
    .select({
      sale: sales,
      soldAt: sql<Date>`${sales.soldAt}`.mapWith(sales.soldAt),
      buyer: { handle: buyers.handle, displayName: buyers.displayName },
      seller: { handle: owners.handle, displayName: owners.displayName },
      soldBy: { handle: staff.handle, displayName: staff.displayName },
      show: { id: shows.id, name: shows.name },
      microseconds: microsecondsOf(sales.soldAt),
    })
    .from(sales)
    .innerJoin(items, eq(items.id, sales.itemId))
    .leftJoin(buyers, eq(buyers.id, sales.buyerId))
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, sales.sellerId))
    .innerJoin(owners, eq(owners.id, sellerAccounts.ownerUserId))
    .innerJoin(staff, eq(staff.id, sales.soldBy))
    .leftJoin(shows, eq(shows.id, sales.showId))
    .where(
      and(
        where,
        isNotNull(sales.soldAt), // an online one has none before it is paid
        comesAfter(sales.soldAt, sales.id, after),
      ),
    )
    .orderBy(sql`${sales.soldAt} desc`, sql`${sales.id} desc`)
    .limit(limit + 1);
  const page = cutPage(rows, limit, ({ sale, microseconds }) => ({ id: sale.id, microseconds }));
  const known = await describeItems(
    db,
    page.rows.map(({ sale }) => sale.itemId),
  );
  return {
    // null = a slab that nobody has named
    rows: page.rows.map((row) => ({ ...row, title: known.get(row.sale.itemId)?.title ?? null })),
    next: page.next,
  };
}
type ListedSale = Awaited<ReturnType<typeof listSales>>['rows'][number];

/** The sales of one side. */
export function salesOf(
  side: { sellerId: string } | { buyerId: string },
  showId: string | undefined,
): SQL | undefined {
  return and(
    'sellerId' in side ? eq(sales.sellerId, side.sellerId) : eq(sales.buyerId, side.buyerId),
    showId === undefined ? undefined : eq(sales.showId, showId),
  );
}

/** Sales as one side sees them. The buyer sees the photo too, although the item is not public any more. */
export async function viewSales(
  views: ViewDependencies,
  you: DealSide,
  rows: readonly ListedSale[],
) {
  const photos = await loadThumbnails(
    views,
    rows.map(({ sale }) => sale.itemId),
  );
  return rows.map(({ sale, soldAt, title, buyer, seller, soldBy, show }) => ({
    id: sale.id,
    you,
    item: { id: sale.itemId, title, photo: photos.get(sale.itemId) ?? null },
    other: you === 'buyer' ? seller : buyer,
    priceCents: sale.priceCents,
    currency: sale.currency,
    soldAt,
    show,
    offerId: sale.offerId,
    soldBy: you === 'seller' ? soldBy : null,
  }));
}

/** What the seller reads after they have marked an item as sold. */
export async function loadBoothSale(views: ViewDependencies, saleId: string) {
  const { rows } = await listSales(views.db, eq(sales.id, saleId), { limit: 1 });
  const [row, view] = [rows[0], (await viewSales(views, 'seller', rows))[0]];
  if (row === undefined || view === undefined) throw noSuchSale();
  return {
    ...view,
    heldFor: await findHolder(views.db, saleId),
  };
}

/**
 * Who had the item on hold and did not get it, also when the sale is sent again. A sale and the hold that it
 * ends are written in one transaction, so both have the same time.
 */
async function findHolder(db: Reader, saleId: string) {
  const [holder] = await db
    .select({ handle: users.handle, displayName: users.displayName, threadId: threads.id })
    .from(sales)
    .innerJoin(
      reservations,
      and(
        eq(reservations.itemId, sales.itemId),
        eq(reservations.releasedAt, sales.createdAt),
        eq(reservations.releaseReason, 'sold_to_other'),
      ),
    )
    .innerJoin(users, eq(users.id, reservations.buyerId))
    .leftJoin(
      threads,
      and(eq(threads.itemId, sales.itemId), eq(threads.buyerId, reservations.buyerId)),
    )
    .where(eq(sales.id, saleId));
  return holder ?? null;
}

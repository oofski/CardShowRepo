import { businessConfig } from '@app/config';
import {
  booths,
  cards,
  closeOffers,
  type Database,
  endHold,
  items,
  lockItem,
  offers,
  reservations,
  sales,
  sealedProducts,
  sellerAccounts,
  shows,
  type Transaction,
  users,
  writeAudit,
} from '@app/db';
import { COUNTED_SALE_STATES, type DealSide, publicationsLeft, saleStateAfter } from '@app/domain';
import { and, eq, inArray, isNull, ne, type SQL, sql } from 'drizzle-orm';
import { alias, type PgColumn } from 'drizzle-orm/pg-core';

import type { LoadedAccount } from './accounts.ts';
import { describeBox, describeCard } from './catalog.ts';
import { loadThumbnails, type ViewDependencies } from './deal-views.ts';
import { HttpError } from './errors.ts';
import { idFor } from './ids.ts';
import { lockSeller, noSuchItem } from './items.ts';
import { badField } from './shows.ts';

type Reader = Pick<Database, 'select'>;
type SaleRow = typeof sales.$inferSelect;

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
 * nothing changes, also when the sale was taken back since.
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
  if (showId !== null) await refuseOtherShow(tx, item.sellerId, showId);
  const buyerId = offerId === undefined ? null : await findBuyer(tx, item.id, offerId);

  const hold = await endHold(tx, item.id, (held) =>
    held.buyerId === buyerId ? 'sold' : 'sold_to_other',
  );
  await closeOffers(tx, userId, eq(offers.itemId, item.id), 'sold');
  await tx.insert(sales).values({
    id: saleId,
    itemId: item.id,
    sellerId: item.sellerId,
    buyerId,
    offerId: offerId ?? null,
    showId,
    soldAt,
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
  const [sale] = await tx
    .select({ id: sales.id })
    .from(sales)
    .where(and(eq(sales.itemId, itemId), isNull(sales.undoneAt)));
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

/** Reads the table, because the view of public booths forgets a show that is over. */
export async function refuseOtherShow(
  tx: Transaction,
  sellerId: string,
  showId: string,
): Promise<void> {
  const [booth] = await tx
    .select({ id: booths.id })
    .from(booths)
    .innerJoin(shows, eq(shows.id, booths.showId))
    .where(
      and(
        eq(booths.sellerId, sellerId),
        eq(booths.showId, showId),
        inArray(booths.status, ['claimed', 'confirmed']),
        isNull(shows.cancelledAt),
      ),
    );
  if (booth === undefined) {
    throw new HttpError(409, 'not_at_show', 'This seller has no booth at this show');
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

const canBeUndoneUntil = ({ createdAt }: Pick<SaleRow, 'createdAt'>): Date =>
  new Date(createdAt.getTime() + businessConfig.windows.undoBoothSaleMinutes * MINUTE);

/**
 * Takes back a sale that was a mistake (Q35). The row stays, or a late copy of the sale would sell the item
 * again. Neither the hold nor the offers that the sale has ended come back.
 */
export async function undoSale(
  tx: Transaction,
  account: Pick<LoadedAccount, 'id' | 'memberships'>,
  saleId: string,
) {
  const find = () => tx.select().from(sales).where(eq(sales.id, saleId));
  const [found] = await find();
  // The same answer for the sale of someone else.
  if (found === undefined || !account.memberships.some((one) => one.sellerId === found.sellerId)) {
    throw noSuchSale();
  }
  const seller = await lockSeller(tx, found.sellerId); // the item can take a place in the plan again
  const item = await lockItem(tx, found.itemId);
  const [sale] = await find(); // again, because it can have changed while we waited
  if (item === undefined || sale === undefined) throw noSuchSale();
  const { id, version } = item;
  const before = { saleState: item.saleState, visibility: item.visibility };
  if (sale.undoneAt !== null) {
    const { undoneAt } = sale;
    return { id: saleId, undoneAt, item: { id, version, ...before }, isPlanFull: false };
  }
  if (canBeUndoneUntil(sale).getTime() <= Date.now()) {
    throw new HttpError(409, 'too_late', 'This sale is too old to be taken back');
  }
  const saleState = saleStateAfter(item.saleState, 'booth_sale_undone');
  if (saleState === undefined) {
    throw new HttpError(409, 'not_at_booth', 'Only a sale at the booth can be taken back');
  }

  const isPlanFull = item.visibility !== 'private' && !(await hasPlaceLeft(tx, seller));
  const after = { saleState, visibility: isPlanFull ? ('private' as const) : item.visibility };
  const undoneAt = new Date();
  await tx.update(sales).set({ undoneAt }).where(eq(sales.id, saleId));
  const changed = { ...after, version: version + 1 };
  await tx.update(items).set(changed).where(eq(items.id, id));
  await writeAudit(tx, {
    actorId: account.id,
    action: 'item.sale_undone',
    entity: 'item',
    entityId: id,
    before: { ...before, saleId },
    after,
  });
  return { id: saleId, undoneAt, item: { id, ...changed }, isPlanFull };
}

/** Whether the plan allows one more published item. The caller holds the seller. */
async function hasPlaceLeft(
  tx: Transaction,
  { id, plan }: Awaited<ReturnType<typeof lockSeller>>,
): Promise<boolean> {
  const limit = businessConfig.plans[plan].publishedItemLimit;
  if (limit === null) return true;
  const published = await tx.$count(
    items,
    and(
      eq(items.sellerId, id),
      ne(items.visibility, 'private'),
      inArray(items.saleState, [...COUNTED_SALE_STATES]),
    ),
  );
  return publicationsLeft(limit, published) > 0;
}

const noSuchSale = () => new HttpError(404, 'not_found', 'There is no such sale');

const buyers = alias(users, 'buyer');
const owners = alias(users, 'owner');

export interface Page {
  after?: string | undefined;
  limit: number;
}

/** Sales, the newest first. Staff and buyers read them too, so nothing about costs belongs in here. */
export async function listSales(db: Reader, where: SQL | undefined, { after, limit }: Page) {
  const rows = await db
    .select({
      sale: sales,
      copy: { serial: items.serial, grader: items.grader, grade: items.grade },
      card: cards,
      box: sealedProducts,
      buyer: { handle: buyers.handle, displayName: buyers.displayName },
      seller: { handle: owners.handle, displayName: owners.displayName },
      show: { id: shows.id, name: shows.name },
      microseconds: microsecondsOf(sales.soldAt),
    })
    .from(sales)
    .innerJoin(items, eq(items.id, sales.itemId))
    .leftJoin(cards, eq(cards.id, items.cardId))
    .leftJoin(sealedProducts, eq(sealedProducts.id, items.sealedProductId))
    .leftJoin(buyers, eq(buyers.id, sales.buyerId))
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, sales.sellerId))
    .innerJoin(owners, eq(owners.id, sellerAccounts.ownerUserId))
    .leftJoin(shows, eq(shows.id, sales.showId))
    .where(
      and(
        where,
        after === undefined
          ? undefined
          : sql`(${sales.soldAt}, ${sales.id}) < ${readCursor(after).place}`,
      ),
    )
    .orderBy(sql`${sales.soldAt} desc`, sql`${sales.id} desc`)
    .limit(limit + 1);
  const page = rows.map(({ copy, card, box, ...row }) => ({
    ...row,
    title: titleOf(copy, card, box),
  }));
  return cutPage(page, limit, ({ sale, microseconds }) => ({ id: sale.id, microseconds }));
}
type ListedSale = Awaited<ReturnType<typeof listSales>>['rows'][number];

/** The words of loadTitle() in deals.ts, for many items in one query. null = a slab that nobody has named. */
function titleOf(
  { serial, grader, grade }: Pick<typeof items.$inferSelect, 'serial' | 'grader' | 'grade'>,
  card: typeof cards.$inferSelect | null,
  box: typeof sealedProducts.$inferSelect | null,
): string | null {
  if (box !== null) return describeBox(box);
  if (card === null) return null;
  return [describeCard(card), serial, grader, grade].filter((part) => part !== null).join(' ');
}

/** The sales of one side, without those that were taken back. */
export function salesOf(
  side: { sellerId: string } | { buyerId: string },
  showId: string | undefined,
): SQL | undefined {
  return and(
    'sellerId' in side ? eq(sales.sellerId, side.sellerId) : eq(sales.buyerId, side.buyerId),
    showId === undefined ? undefined : eq(sales.showId, showId),
    isNull(sales.undoneAt),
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
  return rows.map(({ sale, title, buyer, seller, show }) => ({
    id: sale.id,
    you,
    item: { id: sale.itemId, title, photo: photos.get(sale.itemId) ?? null },
    other: you === 'buyer' ? seller : buyer,
    priceCents: sale.priceCents,
    currency: sale.currency,
    soldAt: sale.soldAt,
    show,
    offerId: sale.offerId,
    canBeUndoneUntil: you === 'seller' ? canBeUndoneUntil(sale) : null,
  }));
}

/** What the seller reads after they have marked an item as sold. */
export async function loadBoothSale(views: ViewDependencies, saleId: string) {
  const { rows } = await listSales(views.db, eq(sales.id, saleId), { limit: 1 });
  const [row, view] = [rows[0], (await viewSales(views, 'seller', rows))[0]];
  if (row === undefined || view === undefined) throw noSuchSale();
  return {
    ...view,
    undoneAt: row.sale.undoneAt,
    heldFor: await findHolder(views.db, saleId),
  };
}

/**
 * Who had the item on hold and did not get it, also when the sale is sent again. A sale and the hold that it
 * ends are written in one transaction, so both have the same time.
 */
async function findHolder(db: Reader, saleId: string) {
  const [holder] = await db
    .select({ handle: users.handle, displayName: users.displayName })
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
    .where(eq(sales.id, saleId));
  return holder ?? null;
}

interface Place {
  id: string;
  microseconds: string;
}

/** Of a time or a day. A Date only has milliseconds. */
export const microsecondsOf = (column: PgColumn) =>
  sql<string>`(extract(epoch from ${column}) * 1000000)::bigint::text`;

/** One page of rows that were loaded with one more, and where the next one begins. */
export function cutPage<R>(rows: readonly R[], limit: number, placeOf: (row: R) => Place) {
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  return {
    rows: rows.slice(0, limit),
    next: last === undefined ? null : writeCursor(placeOf(last)),
  };
}

/** Where a page ended, as in the inventory. */
const writeCursor = ({ microseconds, id }: Place): string =>
  Buffer.from(`${microseconds}|${id}`).toString('base64url');

const CURSOR = /^(\d{1,16})\|([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

export function readCursor(cursor: string) {
  const [, microseconds, id] = CURSOR.exec(Buffer.from(cursor, 'base64url').toString()) ?? [];
  if (microseconds === undefined || id === undefined) throw badQuery('/after', 'not_a_cursor');
  const time = sql`(timestamptz 'epoch' + ${microseconds}::bigint * interval '1 microsecond')`;
  return { microseconds, id, time, place: sql`(${time}, ${id}::uuid)` };
}

export function badQuery(path: string, issue: string): HttpError {
  return new HttpError(400, 'invalid_request', 'The request querystring is not valid', [
    { path, issue },
  ]);
}

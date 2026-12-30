import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import {
  closeOffers,
  type Database,
  disputes,
  endHold,
  items,
  type JobSender,
  lockItem,
  lockSale,
  moneyMoves,
  moveSale,
  offers,
  reservations,
  type SaleRow,
  sales,
  sellerAccounts,
  shows,
  threads,
  type Transaction,
  users,
  writeAudit,
} from '@app/db';
import {
  type DealSide,
  type DisputeState,
  isRunning,
  saleAfter,
  saleStateAfter,
} from '@app/domain';
import { type PaymentDependencies, readPaymentOf } from '@app/payments';
import { and, eq, inArray, isNotNull, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type { LoadedAccount } from './accounts.ts';
import {
  feesFor,
  frontOf,
  loadFronts,
  paymentStateFor,
  type ViewDependencies,
} from './deal-views.ts';
import { describeItems } from './deals.ts';
import { badField, HttpError } from './errors.ts';
import { idFor } from './ids.ts';
import { noSuchItem } from './items.ts';
import { comesAfter, cutPage, microsecondsOf, type Page } from './pages.ts';
import { findSide, noSuchSale } from './sale-details.ts';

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
  /** The seller knows that someone has paid for it online, and gets the money back. */
  cancelsOnlineSale: boolean;
}

/** The sale of an item that has not come to nothing. The tables allow only one. */
const isAlive = notInArray(sales.state, ['refunded', 'cancelled']);

/**
 * Marks an item as sold at the booth. The buyer has paid and has left with the card, so a hold for someone
 * else does not stop it (D25), and neither does an online sale before the card is sent (Q47). A phone that was
 * offline can send the same sale again at any time. Then nothing changes.
 */
export async function markSold(
  tx: Transaction,
  jobs: JobSender,
  userId: string,
  itemId: string,
  { clientId, priceCents, showId, offerId, soldAt: typedTime, cancelsOnlineSale }: BoothSale,
): Promise<{ saleId: string; isNew: boolean }> {
  const item = await lockItem(tx, itemId);
  if (item === undefined) throw noSuchItem();
  const saleId = idFor(item.id, clientId);
  if ((await tx.$count(sales, eq(sales.id, saleId))) > 0) return { saleId, isNew: false };

  const [other] = await tx
    .select()
    .from(sales)
    .where(and(eq(sales.itemId, item.id), isAlive));
  const saleState =
    other === undefined
      ? saleStateAfter(item.saleState, 'sold_at_booth')
      : saleAfter(other, 'sold_at_booth')?.item;
  if (saleState === undefined) {
    throw soldBefore('already_sold', 'This item is sold already', other?.id);
  }
  if (other?.state === 'sold' && !cancelsOnlineSale) {
    throw soldBefore('sold_online', 'Someone has paid for this item online', other.id);
  }
  const soldAt = readSoldAt(typedTime);
  if (showId !== null) await refuseUnknownShow(tx, showId);
  const buyerId =
    offerId === undefined ? null : await findBuyer(tx, item.id, offerId, other?.offerId);

  // Before moveSale(), which does not know who bought it at the table.
  const hold = await endHold(tx, item.id, (held) =>
    held.buyerId === buyerId ? 'sold' : 'sold_to_other',
  );
  if (other !== undefined) {
    await moveSale(tx, jobs, { item, sale: other, change: 'sold_at_booth', actorId: userId });
  }
  await closeOffers(tx, userId, eq(offers.itemId, item.id), 'sold', buyerId);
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

const soldBefore = (code: string, message: string, saleId: string | undefined) =>
  new HttpError(
    409,
    code,
    message,
    saleId === undefined ? undefined : [{ path: '/saleId', issue: saleId }],
  );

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

/**
 * The offer can be older than its hold: the buyer came late, and the item was still there. An online one only
 * counts when this ends its sale: the buyer has come to the table, and pays there.
 */
async function findBuyer(
  tx: Transaction,
  itemId: string,
  offerId: string,
  endedOfferId: string | null | undefined,
): Promise<string> {
  const isOfItem = and(eq(offers.itemId, itemId), eq(offers.status, 'accepted'));
  const [offer] = await tx
    .select({ buyerId: offers.buyerId })
    .from(offers)
    .where(
      and(
        isOfItem,
        eq(offers.id, offerId),
        or(eq(offers.channel, 'booth'), endedOfferId ? eq(offers.id, endedOfferId) : undefined),
      ),
    );
  if (offer === undefined) {
    throw new HttpError(409, 'no_such_offer', 'There is no accepted offer like this for the item');
  }
  return offer.buyerId;
}

/**
 * What follows when an online offer is accepted: a sale that nobody has paid for, its charge, and the job for
 * it. The caller holds the item, and has made the hold.
 */
export async function beginSale(
  tx: Transaction,
  jobs: JobSender,
  sale: {
    offer: typeof offers.$inferSelect;
    soldBy: string;
    shipToId: string;
    cardRef: string;
    /** What everyone reads about the buyer. They can change it at any time. */
    isAnonymous: boolean;
  },
  actorId: string,
): Promise<void> {
  const { offer, soldBy, shipToId, cardRef, isAnonymous } = sale;
  const { itemId, sellerId, buyerId, shippingPaidBy, shippingCents } = offer;
  const priceCents = offer.amountCents;
  // Without a lock: the plan of this moment counts, and nothing changes the fees later (D28).
  const [seller] = await tx
    .select({ plan: sellerAccounts.plan })
    .from(sellerAccounts)
    .where(eq(sellerAccounts.id, sellerId));
  if (seller === undefined) throw new Error('There is no such seller');
  const fees = feesFor(seller.plan, { priceCents, shippingCents });
  const saleId = randomUUID();
  const states = { state: 'reserved', paymentState: 'processing' } as const;
  await tx.insert(sales).values({
    id: saleId,
    itemId,
    sellerId,
    soldBy,
    buyerId,
    offerId: offer.id,
    channel: 'online',
    ...states,
    dueAt: sql`now() + make_interval(mins => ${businessConfig.windows.fixPaymentMinutes})`,
    priceCents,
    shippingPaidBy,
    shippingCents,
    ...fees,
    isAnonymous,
    shipToId,
  });
  const amountCents = priceCents + shippingCents;
  const charge = { saleId, kind: 'charge', amountCents, paymentMethodRef: cardRef } as const;
  await tx.insert(moneyMoves).values(charge);
  await writeAudit(tx, {
    actorId,
    action: 'sale.created',
    entity: 'sale',
    entityId: saleId,
    after: { ...states, itemId, offerId: offer.id, priceCents, shippingCents, ...fees },
  });
  await jobs.send(tx, 'payments.step', { saleId });
}

const saleOver = () => new HttpError(409, 'sale_over', 'This sale has already ended');

/**
 * The buyer can end a sale until they have paid, and the seller until the card is sent. The item is free at once:
 * the sale can no longer win, and the job stops the payment or gives the money back.
 */
export async function cancelSale(
  tx: Transaction,
  jobs: JobSender,
  account: LoadedAccount,
  saleId: string,
): Promise<void> {
  const { you } = await findSide(tx, account, saleId);
  const locked = await lockSale(tx, saleId);
  if (locked === undefined) throw noSuchSale();
  const change = `cancelled_by_${you}` as const;
  if (locked.sale.endedBecause === change) return; // the same again
  if (!isRunning(locked.sale.state)) throw saleOver();
  if ((await moveSale(tx, jobs, { ...locked, change, actorId: account.id })) === undefined) {
    throw new HttpError(409, 'too_late', 'It is paid or sent, so this side cannot cancel it');
  }
}

/**
 * Looks at the payment of a purchase now, and gives the buyer what they need to pay in another way. It is the
 * secret of the same payment each time, so nobody can pay for one card twice.
 */
export async function readyToPay(
  deps: PaymentDependencies,
  db: Reader,
  account: LoadedAccount,
  saleId: string,
): Promise<{ clientSecret: string | null }> {
  if ((await findSide(db, account, saleId)).you !== 'buyer') throw noSuchSale();
  const payment = await readPaymentOf(deps, saleId);
  const [sale] = await db.select().from(sales).where(eq(sales.id, saleId));
  if (sale?.state === 'refunded' || sale?.state === 'cancelled') throw saleOver();
  return {
    clientSecret: sale?.paymentState === 'failed' ? (payment?.clientSecret ?? null) : null,
  };
}

const buyers = alias(users, 'buyer');
const owners = alias(users, 'owner');
const staff = alias(users, 'staff');

/** Sales, the newest first. Staff and buyers read them too, so nothing about costs belongs in here. */
export async function listSales(
  db: Reader,
  where: SQL | undefined,
  { after, limit }: Page,
  isYourTurn: SQL<boolean> = sql<boolean>`false`,
) {
  const rows = await db
    .select({
      sale: sales,
      soldAt: sql<Date>`${sales.soldAt}`.mapWith(sales.soldAt),
      buyer: { handle: buyers.handle, displayName: buyers.displayName },
      seller: { handle: owners.handle, displayName: owners.displayName },
      soldBy: { handle: staff.handle, displayName: staff.displayName },
      show: { id: shows.id, name: shows.name },
      offerTitle: offers.itemTitle,
      dispute: { id: disputes.id, reason: disputes.reason, status: disputes.status },
      isYourTurn,
      microseconds: microsecondsOf(sales.soldAt),
    })
    .from(sales)
    .leftJoin(disputes, eq(disputes.saleId, sales.id))
    .innerJoin(items, eq(items.id, sales.itemId))
    .leftJoin(buyers, eq(buyers.id, sales.buyerId))
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, sales.sellerId))
    .innerJoin(owners, eq(owners.id, sellerAccounts.ownerUserId))
    .innerJoin(staff, eq(staff.id, sales.soldBy))
    .leftJoin(shows, eq(shows.id, sales.showId))
    .leftJoin(offers, and(eq(offers.id, sales.offerId), eq(sales.channel, 'online')))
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
    rows: page.rows.map(({ offerTitle, ...row }) => ({
      ...row,
      // An item that came back can be another card by now. null = a slab that nobody has named
      title: offerTitle ?? known.get(row.sale.itemId)?.title ?? null,
    })),
    next: page.next,
  };
}
/** Paid and not over yet. Only with it Postgres can use the index of what still runs. */
const stillRuns = isNotNull(sales.dueAt);

/**
 * Whether nothing goes on before this person has done something, on this side. Otherwise the clock ends it for
 * them. Nobody has to be told that a parcel is on its way.
 */
export function isTurnOf(userId: string, you: DealSide): SQL<boolean> {
  const isDisputed = (states: DisputeState[]) =>
    sql`exists (select from app.disputes where disputes.sale_id = sales.id
      and disputes.status in ${states})`;
  if (you === 'buyer') {
    return sql`(${sales.buyerId} = ${userId} and ${stillRuns} and ${isDisputed(['return'])})`;
  }
  // Whoever bought it and joined the staff later stays the buyer of this deal.
  const isTheirs = sql`${sales.buyerId} is distinct from ${userId}`;
  // While the bank has the money, the card has to stay.
  const canSend = sql`${sales.state} = 'sold' and not exists (select from app.chargebacks
    where chargebacks.sale_id = sales.id and chargebacks.status = 'open' and not chargebacks.is_refundable)`;
  return sql`(${isTheirs} and ${stillRuns} and (${canSend} or ${isDisputed(['seller', 'returning'])}))`;
}

/** The sales that wait for this person, or for anyone who works for the same seller, or their purchases that do. */
export function countWaitingFor(
  db: Pick<Database, '$count'>,
  { id, memberships }: LoadedAccount,
  you: DealSide,
): Promise<number> {
  if (you === 'buyer') return db.$count(sales, isTurnOf(id, 'buyer'));
  const sellerIds = memberships.map(({ sellerId }) => sellerId);
  return db.$count(sales, and(inArray(sales.sellerId, sellerIds), isTurnOf(id, 'seller')));
}

/** Two queries, because each side has an index of its own. */
export const countWaitingSales = async (db: Pick<Database, '$count'>, account: LoadedAccount) =>
  (await countWaitingFor(db, account, 'buyer')) + (await countWaitingFor(db, account, 'seller'));

type ListedSale = Awaited<ReturnType<typeof listSales>>['rows'][number];

/** The sales of one side. */
export function salesOf(
  side: { sellerId: string } | { buyerId: string },
  { showId, isOpen }: { showId?: string | undefined; isOpen?: boolean } = {},
): SQL | undefined {
  return and(
    'sellerId' in side ? eq(sales.sellerId, side.sellerId) : eq(sales.buyerId, side.buyerId),
    showId === undefined ? undefined : eq(sales.showId, showId),
    isOpen === true ? stillRuns : undefined,
  );
}

/** Who reads a list of sales. Only the owner sees what a sale costs the seller. */
export type SalesReader = 'buyer' | 'staff' | 'owner';

/**
 * Sales as one side sees them. The buyer sees the photo too, although the item is not public any more, but not
 * when they got their money back: then it is an item of the seller again.
 */
export async function viewSales(
  views: ViewDependencies,
  reader: SalesReader,
  rows: readonly ListedSale[],
) {
  const isBuyer = reader === 'buyer';
  const you: DealSide = isBuyer ? 'buyer' : 'seller';
  const photos = await loadFronts(
    views,
    rows.flatMap(({ sale }) => (isBuyer && sale.state === 'refunded' ? [] : sale.itemId)),
  );
  return rows.map(({ sale, soldAt, title, buyer, seller, soldBy, show, dispute, isYourTurn }) => ({
    id: sale.id,
    you,
    item: { id: sale.itemId, title, ...frontOf(photos, sale.itemId) },
    other: isBuyer ? seller : buyer,
    channel: sale.channel,
    state: sale.state,
    paymentState: paymentStateFor(you, sale.paymentState),
    dueAt: sale.dueAt,
    isYourTurn,
    dispute,
    endedBecause: sale.endedBecause,
    priceCents: sale.priceCents,
    currency: sale.currency,
    shippingPaidBy: sale.shippingPaidBy,
    shippingCents: sale.shippingCents,
    chargedCents: sale.chargedCents,
    fees: reader === 'owner' ? feesIn(sale) : null,
    soldAt,
    show,
    offerId: sale.offerId,
    soldBy: isBuyer ? null : soldBy,
  }));
}
const feesIn = ({ processingCents, appFeeCents, sellerCents }: SaleRow) => ({
  processingCents,
  appFeeCents,
  sellerCents,
});

/** What the seller reads after they have marked an item as sold. */
export async function loadBoothSale(
  views: ViewDependencies,
  reader: Exclude<SalesReader, 'buyer'>,
  saleId: string,
) {
  const { rows } = await listSales(views.db, eq(sales.id, saleId), { limit: 1 });
  const [view] = await viewSales(views, reader, rows);
  if (view === undefined) throw noSuchSale();
  return {
    ...view,
    heldFor: await findHolder(views.db, saleId),
  };
}

/**
 * Who had the item on hold or had paid for it online, and did not get it, also when the sale is sent again. A
 * sale and the hold that it ends are written in one transaction, so both have the same time. An item is sold at
 * a booth only once, so it has ended at most one online sale.
 */
async function findHolder(db: Reader, saleId: string) {
  const online = alias(sales, 'online');
  const buyerId = sql`coalesce(${reservations.buyerId}, ${online.buyerId})`;
  const [holder] = await db
    .select({ handle: users.handle, displayName: users.displayName, threadId: threads.id })
    .from(sales)
    .leftJoin(
      reservations,
      and(
        eq(reservations.itemId, sales.itemId),
        eq(reservations.releasedAt, sales.createdAt),
        eq(reservations.releaseReason, 'sold_to_other'),
      ),
    )
    .leftJoin(
      online,
      and(
        eq(online.itemId, sales.itemId),
        eq(online.endedBecause, 'sold_at_booth'),
        sql`${online.buyerId} is distinct from ${sales.buyerId}`, // they came to the table
      ),
    )
    .innerJoin(users, eq(users.id, buyerId))
    .leftJoin(threads, and(eq(threads.itemId, sales.itemId), eq(threads.buyerId, users.id)))
    .where(eq(sales.id, saleId));
  return holder ?? null;
}

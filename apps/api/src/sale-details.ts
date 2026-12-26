import { type Database, offers, sales, sellerAccounts, shows, threads, users } from '@app/db';
import {
  DEAL_SIDES,
  DEAL_STATES,
  type DealSide,
  ENDED_BECAUSE,
  OFFER_CHANNELS,
  PAYMENT_PROBLEMS,
  PAYMENT_STATES,
} from '@app/domain';
import { and, eq, inArray, or, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import type { LoadedAccount } from './accounts.ts';
import { buyers, owners } from './contacts.ts';
import { loadThumbnails, paymentStateFor, type ViewDependencies } from './deal-views.ts';
import { describeItems } from './deals.ts';
import { HttpError } from './errors.ts';
import { centsSchema, publicSellerSchema } from './fields.ts';

type Reader = Pick<Database, 'select'>;
type Account = Pick<LoadedAccount, 'id' | 'memberships'>;

const staff = alias(users, 'staff');

/** What a sale costs whom. Only for the owner of the seller account. */
const feesSchema = z
  .object({
    processingCents: centsSchema.describe('What the card payment costs'),
    appFeeCents: centsSchema,
    sellerCents: centsSchema.describe('What the seller gets'),
  })
  .meta({ id: 'SaleFees' });

/** Everything that the two sides see of a sale. What only one of them may see is null for the other. */
export const saleDetailSchema = z
  .object({
    id: z.uuid(),
    you: z.enum(DEAL_SIDES).describe('Which side you are on'),
    other: publicSellerSchema
      .nullable()
      .describe('null = a buyer who paid at the table and whom the app does not know'),
    item: z.object({
      id: z.uuid(),
      title: z.string().nullable().describe('null = a slab whose card nobody has named'),
      photo: z.string().nullable().describe('The front, small. The link works for an hour'),
    }),
    channel: z.enum(OFFER_CHANNELS),
    state: z
      .enum(DEAL_STATES)
      .describe('reserved: not paid yet. cancelled: it ended before anyone had paid'),
    paymentState: z
      .enum(PAYMENT_STATES)
      .describe(
        'failed: the buyer can pay in another way until dueAt. payout_pending: the seller gets the money ' +
          'as soon as the payment provider can pay them. This and paid_out are only for the seller: the buyer ' +
          'reads paid',
      ),
    paymentProblem: z
      .enum(PAYMENT_PROBLEMS)
      .nullable()
      .describe(
        'Only for the buyer. declined: try another card. confirm: the bank wants to ask you. Both with ' +
          'POST /sales/{id}/pay',
      ),
    dueAt: z.date().nullable().describe('When the present state ends by itself'),
    endedBecause: z.enum(ENDED_BECAUSE).nullable(),
    priceCents: centsSchema,
    currency: z.literal('USD'),
    shippingPaidBy: z.enum(DEAL_SIDES).nullable().describe('null at a booth'),
    shippingCents: centsSchema.describe('What the buyer pays for shipping, on top of the price'),
    chargedCents: centsSchema.describe('What the buyer pays in all'),
    fees: feesSchema.nullable().describe('Only for the owner of the seller account'),
    soldAt: z.date().nullable().describe('Online: when it was paid. null before'),
    completedAt: z.date().nullable(),
    show: z.object({ id: z.uuid(), name: z.string() }).nullable(),
    soldBy: publicSellerSchema
      .nullable()
      .describe('Who of the seller sold it. Always null for the buyer'),
    offerId: z.uuid().nullable(),
    threadId: z.uuid().nullable().describe('The conversation about it'),
  })
  .meta({ id: 'SaleDetail' });

export const noSuchSale = () => new HttpError(404, 'not_found', 'There is no such sale');

/** The sales that someone may see: what they bought, and those of the sellers that they work for. */
export const isPartOfSale = (account: Account): SQL | undefined => {
  const sellerIds = account.memberships.map((membership) => membership.sellerId);
  return or(eq(sales.buyerId, account.id), inArray(sales.sellerId, sellerIds));
};

/** Which side someone is on. Whoever is both, because they joined the staff later, stays the buyer. */
export async function findSide(
  db: Reader,
  account: Account,
  saleId: string,
): Promise<{ you: DealSide; sellerId: string; isOwner: boolean }> {
  const [sale] = await db
    .select({ buyerId: sales.buyerId, sellerId: sales.sellerId })
    .from(sales)
    .where(and(eq(sales.id, saleId), isPartOfSale(account)));
  if (sale === undefined) throw noSuchSale();
  const you = sale.buyerId === account.id ? 'buyer' : 'seller';
  const membership = account.memberships.find((one) => one.sellerId === sale.sellerId);
  return {
    you,
    sellerId: sale.sellerId,
    isOwner: you === 'seller' && membership?.role === 'owner',
  };
}

/** A sale as this person sees it. One of someone else gives the same answer as one that does not exist. */
export async function loadSaleDetails(
  views: ViewDependencies,
  account: Account,
  saleId: string,
): Promise<z.input<typeof saleDetailSchema>> {
  const { db } = views;
  const { you, isOwner } = await findSide(db, account, saleId);
  const [row] = await db
    .select({
      sale: sales,
      buyer: { handle: buyers.handle, displayName: buyers.displayName },
      seller: { handle: owners.handle, displayName: owners.displayName },
      soldBy: { handle: staff.handle, displayName: staff.displayName },
      show: { id: shows.id, name: shows.name },
      offerTitle: offers.itemTitle,
      threadId: threads.id,
    })
    .from(sales)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, sales.sellerId))
    .innerJoin(owners, eq(owners.id, sellerAccounts.ownerUserId))
    .innerJoin(staff, eq(staff.id, sales.soldBy))
    .leftJoin(buyers, eq(buyers.id, sales.buyerId))
    .leftJoin(shows, eq(shows.id, sales.showId))
    .leftJoin(offers, eq(offers.id, sales.offerId))
    .leftJoin(threads, and(eq(threads.itemId, sales.itemId), eq(threads.buyerId, sales.buyerId)))
    .where(eq(sales.id, saleId));
  if (row === undefined) throw noSuchSale();
  const { sale } = row;
  // The item can become another card after a deal that came to nothing. The offer keeps what it was.
  const title =
    row.offerTitle ?? (await describeItems(db, [sale.itemId])).get(sale.itemId)?.title ?? null;
  const photos = await loadThumbnails(views, [sale.itemId]);
  const isSeller = you === 'seller';
  return {
    id: sale.id,
    you,
    other: isSeller ? row.buyer : row.seller,
    item: { id: sale.itemId, title, photo: photos.get(sale.itemId) ?? null },
    channel: sale.channel,
    state: sale.state,
    paymentState: paymentStateFor(you, sale.paymentState),
    paymentProblem: isSeller ? null : sale.paymentProblem,
    dueAt: sale.dueAt,
    endedBecause: sale.endedBecause,
    priceCents: sale.priceCents,
    currency: sale.currency,
    shippingPaidBy: sale.shippingPaidBy,
    shippingCents: sale.shippingCents,
    chargedCents: sale.chargedCents,
    fees: isOwner
      ? {
          processingCents: sale.processingCents,
          appFeeCents: sale.appFeeCents,
          sellerCents: sale.sellerCents,
        }
      : null,
    soldAt: sale.soldAt,
    completedAt: sale.completedAt,
    show: row.show,
    soldBy: isSeller ? row.soldBy : null,
    offerId: sale.offerId,
    threadId: row.threadId,
  };
}

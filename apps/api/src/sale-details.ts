import { businessConfig } from '@app/config';
import {
  addresses,
  type Database,
  disputeEvidence,
  disputes,
  lockSale,
  offers,
  sales,
  sellerAccounts,
  shows,
  threads,
  type Transaction,
  users,
  writeAudit,
} from '@app/db';
import {
  DEAL_SIDES,
  DEAL_STATES,
  type DealSide,
  ENDED_BECAUSE,
  isRunning,
  OFFER_CHANNELS,
  PAYMENT_PROBLEMS,
  PAYMENT_STATES,
  saleAfter,
} from '@app/domain';
import { and, eq, inArray, or, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import type { LoadedAccount } from './accounts.ts';
import { type Deal, readDeal } from './aftercare.ts';
import { buyers, owners } from './contacts.ts';
import { frontOf, loadFronts, paymentStateFor, type ViewDependencies } from './deal-views.ts';
import { describeItems } from './deals.ts';
import {
  disputeSchema,
  refuseAnswer,
  refuseReport,
  refuseWithdrawal,
  viewDispute,
} from './disputes.ts';
import { HttpError } from './errors.ts';
import { evidenceSchema, loadEvidence, refuseEvidence } from './evidence.ts';
import { centsSchema, idSchema, publicSellerSchema } from './fields.ts';
import { cutSchema, LINK_TIME } from './photo-links.ts';
import { refuseRating, saleRatingsSchema, viewRatings } from './ratings.ts';
import {
  canCorrect,
  refuseReceipt,
  refuseShipping,
  shipmentSchema,
  viewShipment,
} from './shipments.ts';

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

const parcelAddressSchema = z
  .object({
    name: z.string(),
    line1: z.string(),
    line2: z.string().nullable(),
    city: z.string(),
    region: z.string().describe('The state'),
    postalCode: z.string(),
    country: z.literal('US'),
  })
  .meta({ id: 'ParcelAddress' });

/** What someone can do with a sale now. Each has a route. */
const ACTIONS = [
  'pay',
  'cancel',
  'ship',
  'correct_tracking',
  'confirm_received',
  'add_photo',
  'report_problem',
  'report_not_received',
  'refund',
  'take_back',
  'contest',
  'withdraw',
  'rate',
] as const;
type SaleAction = (typeof ACTIONS)[number];

/** Everything that the two sides see of a sale. What only one of them may see is null for the other. */
export const saleDetailSchema = z
  .object({
    id: idSchema,
    you: z.enum(DEAL_SIDES).describe('Which side you are on'),
    other: publicSellerSchema
      .nullable()
      .describe('null = a buyer who paid at the booth and whom the app does not know'),
    item: z.object({
      id: idSchema,
      title: z.string().nullable().describe('null = a slab whose card nobody has named'),
      photo: z
        .string()
        .nullable()
        .describe(
          `The front, small. ${LINK_TIME}. null for the buyer once it is refunded or cancelled`,
        ),
      photoCut: cutSchema,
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
    dueAt: z
      .date()
      .nullable()
      .describe(
        'When the present state ends by itself. Show no time while a payment is processing or an admin ' +
          'decides (dispute.status is admin): these waits have no end, and we only look again then',
      ),
    endedBecause: z.enum(ENDED_BECAUSE).nullable(),
    priceCents: centsSchema,
    currency: z.literal('USD'),
    shippingPaidBy: z.enum(DEAL_SIDES).nullable().describe('null at a booth'),
    shippingCents: centsSchema.describe('What the buyer pays for shipping, on top of the price'),
    chargedCents: centsSchema.describe('What the buyer pays in all'),
    fees: feesSchema.nullable().describe('Only for the owner of the seller account'),
    soldAt: z.date().nullable().describe('Online: when it was paid. null before'),
    completedAt: z.date().nullable(),
    show: z.object({ id: idSchema, name: z.string() }).nullable(),
    soldBy: publicSellerSchema
      .nullable()
      .describe('Who of the seller sold it. Always null for the buyer'),
    offerId: idSchema.nullable(),
    threadId: idSchema.nullable().describe('The conversation about it'),
    actions: z
      .array(z.enum(ACTIONS))
      .describe(
        'What you can do now. ship: also a buyer who sends a card back. report_problem: the card is ' +
          'damaged, fake or another one, and needs a photo. refund, take_back and contest: answer the ' +
          'dispute',
      ),
    shipTo: parcelAddressSchema
      .nullable()
      .describe(
        'For the buyer until the sale is over. For the seller from the payment until the ' +
          `${businessConfig.windows.inspectionMinutes / 60} hours after ` +
          'the delivery are over, or there is a dispute',
      ),
    returnTo: parcelAddressSchema
      .nullable()
      .describe(
        'Where the buyer has to send the card back. Only for the buyer, while they have to',
      ),
    shipment: shipmentSchema.nullable(),
    returnShipment: shipmentSchema.nullable().describe('The card on its way back to the seller'),
    dispute: disputeSchema.nullable(),
    photos: z
      .array(evidenceSchema)
      .describe(
        'For a dispute. Your own, and those of the other side once there is one. Empty when the sale is over',
      ),
    isBankDisputeOpen: z
      .boolean()
      .describe(
        'The buyer has asked their bank for the money. When the seller is not paid yet, that waits for the ' +
          'bank. The rest goes on, but a card can only be sent while "ship" is in actions',
      ),
    isAnonymous: z
      .boolean()
      .describe(
        'What everyone else reads about the buyer once the sale is completed: "anonymous", or their name. ' +
          'Only the buyer changes it, with PATCH /sales/{id}. It means nothing for a sale at a booth',
      ),
    ratings: saleRatingsSchema,
  })
  .meta({ id: 'SaleDetail' });

export const noSuchSale = () => new HttpError(404, 'not_found', 'There is no such sale');
export const noSuchDispute = () => new HttpError(404, 'not_found', 'There is no such dispute');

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

/** The sale of a dispute, and which side someone is on. The same answer for one that does not exist. */
export async function findDispute(
  db: Reader,
  account: Account,
  disputeId: string,
): Promise<{ you: DealSide; saleId: string }> {
  const [found] = await db
    .select({ saleId: disputes.saleId, buyerId: sales.buyerId })
    .from(disputes)
    .innerJoin(sales, eq(sales.id, disputes.saleId))
    .where(and(eq(disputes.id, disputeId), isPartOfSale(account)));
  if (found === undefined) throw noSuchDispute();
  return { you: found.buyerId === account.id ? 'buyer' : 'seller', saleId: found.saleId };
}

/** From the rules that the routes ask, so a button never does something else than its route. */
function actionsOf(deal: Deal, you: DealSide): SaleAction[] {
  const { sale, dispute } = deal;
  const isBuyer = you === 'buyer';
  const canAnswer = (answer: Parameters<typeof refuseAnswer>[1]) =>
    !isBuyer && dispute !== undefined && refuseAnswer(dispute, answer) === undefined;
  const can: Record<SaleAction, boolean> = {
    pay: isBuyer && sale.paymentState === 'failed',
    cancel: saleAfter(sale, isBuyer ? 'cancelled_by_buyer' : 'cancelled_by_seller') !== undefined,
    ship: refuseShipping(deal, you) === undefined,
    correct_tracking: canCorrect(deal, you),
    confirm_received: refuseReceipt(deal, you) === undefined,
    add_photo: refuseEvidence(deal) === undefined,
    report_problem: isBuyer && refuseReport(deal, 'damaged') === undefined,
    report_not_received: isBuyer && refuseReport(deal, 'not_received') === undefined,
    refund: canAnswer('refund'),
    take_back: canAnswer('return'),
    contest: canAnswer('contest'),
    withdraw:
      isBuyer && dispute !== undefined && refuseWithdrawal({ ...deal, dispute }) === undefined,
    rate: refuseRating(deal, you) === undefined,
  };
  return ACTIONS.filter((action) => can[action]);
}

/**
 * Where the parcels go, for whoever has to know it now. Nobody reads an address once the sale is over, and the
 * seller only until there is a dispute.
 */
async function loadAddresses(db: Reader, { sale, dispute }: Deal, you: DealSide) {
  const isBuyer = you === 'buyer';
  const seesTarget = isBuyer
    ? isRunning(sale.state)
    : ['sold', 'shipped', 'delivered'].includes(sale.state);
  const isGoingBack = dispute?.status === 'return' || dispute?.status === 'returning';
  const shipToId = seesTarget ? sale.shipToId : null;
  const returnToId = isBuyer && isGoingBack ? dispute.returnToId : null;
  const ids = [shipToId, returnToId].filter((id) => id !== null);
  const found = await db
    .select({
      id: addresses.id,
      address: {
        name: addresses.name,
        line1: addresses.line1,
        line2: addresses.line2,
        city: addresses.city,
        region: addresses.region,
        postalCode: addresses.postalCode,
        country: addresses.country,
      },
    })
    .from(addresses)
    .where(inArray(addresses.id, ids));
  const of = (id: string | null) => found.find((row) => row.id === id)?.address ?? null;
  return { shipTo: of(shipToId), returnTo: of(returnToId) };
}

/** What someone sees of the photos: their own, and those of the other side once a dispute is open. */
async function loadPhotosFor(views: ViewDependencies, { sale, dispute }: Deal, you: DealSide) {
  if (!isRunning(sale.state)) return [];
  const isMine = eq(disputeEvidence.side, you);
  const isShown = dispute === undefined ? isMine : or(isMine, eq(disputeEvidence.status, 'ready'));
  const where = and(eq(disputeEvidence.saleId, sale.id), isShown);
  return loadEvidence(views.db, views.storage, where, views.onUnavailable);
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
  const isSeller = you === 'seller';
  // Then the item can be private again, with a new photo that the buyer has never seen.
  const isHidden = !isSeller && (sale.state === 'refunded' || sale.state === 'cancelled');
  const photos = await loadFronts(views, isHidden ? [] : [sale.itemId]);
  const deal = await readDeal(db, sale);
  return {
    id: sale.id,
    you,
    other: isSeller ? row.buyer : row.seller,
    item: { id: sale.itemId, title, ...frontOf(photos, sale.itemId) },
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
    actions: actionsOf(deal, you),
    ...(await loadAddresses(db, deal, you)),
    shipment: viewShipment(deal, 'to_buyer', you),
    returnShipment: viewShipment(deal, 'to_seller', you),
    dispute: deal.dispute === undefined ? null : viewDispute(deal.dispute),
    photos: await loadPhotosFor(views, deal, you),
    isBankDisputeOpen: deal.openCases.length > 0,
    isAnonymous: sale.isAnonymous,
    ratings: viewRatings(deal, you),
  };
}

/**
 * Whether everyone reads the name of the buyer (DEAL-3). Only the buyer says it, at any time: the seller knows
 * them in any case. The lock keeps it apart from a change of the sale at the same moment.
 */
export async function setAnonymous(
  tx: Transaction,
  account: Account,
  saleId: string,
  isAnonymous: boolean,
): Promise<void> {
  const { you } = await findSide(tx, account, saleId);
  const sale = you === 'buyer' ? (await lockSale(tx, saleId))?.sale : undefined;
  if (sale === undefined) throw noSuchSale();
  if (sale.channel !== 'online') {
    throw new HttpError(409, 'not_online', 'Nobody else sees a sale at a booth');
  }
  if (sale.isAnonymous === isAnonymous) return;
  await tx.update(sales).set({ isAnonymous }).where(eq(sales.id, saleId));
  await writeAudit(tx, {
    actorId: account.id,
    action: 'sale.anonymous_changed',
    entity: 'sale',
    entityId: saleId,
    before: { isAnonymous: sale.isAnonymous },
    after: { isAnonymous },
  });
}

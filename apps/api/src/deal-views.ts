import { businessConfig } from '@app/config';
import {
  type Database,
  isHeld,
  isInShownCollection,
  items,
  offers,
  offerStatus,
  reservations,
  sales,
  saleStateNow,
  sellerAccounts,
  threads,
  users,
} from '@app/db';
import {
  DEAL_SIDES,
  DEAL_STATES,
  type DealSide,
  EXPIRED_BECAUSE,
  feesOf,
  OFFER_CHANNELS,
  OFFER_STATES,
  PAYMENT_PROBLEMS,
  PAYMENT_STATES,
  type PaymentState,
  RELEASE_REASONS,
  type ReleaseReason,
} from '@app/domain';
import type { PhotoStorage } from '@app/providers';
import { and, eq, inArray, or, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import { answersFor, type LoadedAccount } from './accounts.ts';
import { buyers, isClosed, owners } from './contacts.ts';
import { boothSchema, centsSchema, idSchema, publicSellerSchema } from './fields.ts';
import { loadBoothsNow } from './listings.ts';
import { cutSchema, LINK_TIME } from './photo-links.ts';
import { loadPublicPhotos, type PublicPhoto } from './photos.ts';
import { loadRatings, ratingSummarySchema } from './ratings.ts';

type Reader = Pick<Database, 'select'>;
type Account = Pick<LoadedAccount, 'id' | 'memberships' | 'collector'>;

const staff = alias(users, 'staff');

export const personSchema = publicSellerSchema.describe('The other side: the seller, or the buyer');

/** What both sides of an offer see. Nothing here says who works for the seller, or that others made offers. */
export const offerSchema = z
  .object({
    id: idSchema,
    you: z.enum(DEAL_SIDES).describe('Which side you are on'),
    other: personSchema.extend({
      rating: ratingSummarySchema
        .nullable()
        .describe('How others have rated them, as a seller or as a buyer. null = nobody has yet'),
    }),
    itemId: idSchema
      .nullable()
      .describe(
        'null for the buyer when the item is not public any more or the two cannot write to each other, ' +
          'unless they hold or bought it. With inCollection always null for the buyer, because no listing shows it',
      ),
    title: z.string().describe('What the item was when the offer was made'),
    photo: z.string().nullable().describe(`The front, small. ${LINK_TIME}`),
    photoCut: cutSchema,
    channel: z
      .enum(OFFER_CHANNELS)
      .describe(
        'booth: you meet and pay there. online: it is sent. With inCollection it is booth too, although there is none',
      ),
    inCollection: z
      .boolean()
      .describe(
        'For a card that its owner only showed in their collection. The two agree themselves how to pay and hand it ' +
          'over: say that the app takes no money and does not hold it. The owner ends it with POST /reservations/{id}/done',
      ),
    amountCents: centsSchema.describe('For the item, without shipping'),
    currency: z.literal('USD'),
    shippingPaidBy: z.enum(DEAL_SIDES).nullable().describe('null at a booth'),
    shippingCents: centsSchema.describe('What the buyer pays for shipping, on top of the amount'),
    madeBy: z.enum(DEAL_SIDES),
    status: z.enum(OFFER_STATES),
    expiredBecause: z
      .enum(EXPIRED_BECAUSE)
      .nullable()
      .describe(
        'other_accepted: the seller has accepted another offer or a bid for the item. It can be a bid of the ' +
          'same buyer, so do not say that someone else has it',
      ),
    expiresAt: z.date(),
    isYourTurn: z
      .boolean()
      .describe(
        'You can accept, counter or decline it. When it is false and the offer is open, you can withdraw it',
      ),
    parentOfferId: idSchema.nullable().describe('The offer that this one answers'),
    bidId: idSchema
      .nullable()
      .describe('The bid that a seller accepted. Such an offer is accepted from the beginning'),
    hold: z
      .object({
        id: idSchema,
        isActive: z.boolean(),
        expiresAt: z.date().nullable().describe('null = until it is paid'),
        endedBecause: z.enum(RELEASE_REASONS).nullable(),
      })
      .nullable()
      .describe('Only of an accepted offer. The item is held for the buyer while it is active'),
    booth: boothSchema
      .nullable()
      .describe(
        'Where the item is now, so where the two meet. Only at a booth, and only while the offer is open or the item is on ' +
          'hold for the buyer. null = it is not at a show that is on (any more), or the seller is at two shows now and ' +
          'only they know at which one it is: ask them',
      ),
    canBeDone: z
      .boolean()
      .describe(
        'You can say that the buyer has it: POST /reservations/{id}/done. Only for the side of the owner, with ' +
          'inCollection. Also after the time of the hold, as long as nobody else has it and it is not for sale',
      ),
    sale: z
      .object({
        id: idSchema,
        state: z
          .enum(DEAL_STATES)
          .describe('reserved: not paid yet. cancelled: it ended before anyone had paid'),
        paymentState: z
          .enum(PAYMENT_STATES)
          .describe(
            'failed: the buyer can pay in another way until payBy. none: paid at the booth. payout_pending ' +
              'and paid_out: only for the seller, and the buyer reads paid',
          ),
        payBy: z.date().nullable().describe('Only while it is not paid'),
        problem: z
          .enum(PAYMENT_PROBLEMS)
          .nullable()
          .describe(
            'Only for the buyer. declined: try another card. confirm: the bank wants to ask you. Both with ' +
              'POST /sales/{id}/pay',
          ),
      })
      .nullable()
      .describe(
        'What came of it: online from the moment when it was accepted, and at the booth when the buyer has ' +
          'bought it with this offer. Then it does not matter how the hold ended',
      ),
    youGetCents: centsSchema
      .nullable()
      .describe(
        'What the seller gets after all fees, with the shipping that the buyer pays. An estimate with your ' +
          'present plan until the offer is accepted, and fixed after that. Only for the owner of the seller account, ' +
          'and null with inCollection',
      ),
    askingPriceCents: centsSchema
      .nullable()
      .describe(
        'What the item costs now. Only for the seller, and null for the buyer, without a price or with inCollection',
      ),
    handledBy: publicSellerSchema
      .nullable()
      .describe(
        'Who of the seller made this offer or answered it. A block does not change it. Always null for the buyer',
      ),
    threadId: idSchema.nullable().describe('The conversation about it'),
    canWrite: z
      .boolean()
      .describe('The two can still write to each other. A hold goes on when they cannot'),
    createdAt: z.date(),
  })
  .meta({ id: 'Offer' });
export type OfferView = z.infer<typeof offerSchema>;

/** The offers that someone may see: their own, and those of the sellers that they work for. */
export const isPartOfOffer = (account: Account): SQL | undefined => {
  const sellerIds = answersFor(account).map((membership) => membership.sellerId);
  return or(eq(offers.buyerId, account.id), inArray(offers.sellerId, sellerIds));
};

/**
 * These offers as this person sees them, in the same order. One that they are not part of is missing. Every
 * answer with an offer comes from here, so that no route can show more.
 */
export async function loadOffers(
  { db, storage, onUnavailable }: ViewDependencies,
  account: Account,
  offerIds: readonly string[],
): Promise<OfferView[]> {
  if (offerIds.length === 0) return [];
  const isOver = sql`${reservations.expiresAt} <= now()`;
  const hasEnded = sql`${sales.state} in ('refunded', 'cancelled')`;
  // Someone who comes to the table to pay for an online purchase has two with one offer.
  const sale = db
    .select({
      id: sales.id,
      state: sales.state,
      paymentState: sales.paymentState,
      dueAt: sales.dueAt,
      paymentProblem: sales.paymentProblem,
      sellerCents: sales.sellerCents,
    })
    .from(sales)
    .where(and(eq(sales.itemId, offers.itemId), eq(sales.offerId, offers.id)))
    .orderBy(hasEnded)
    .limit(1)
    .as('sale');
  const rows = await db
    .select({
      offer: offers,
      status: offerStatus,
      // A block hides it too, or the buyer could tell it from a seller who is suspended (D26).
      isListed: sql<boolean>`case when ${offers.inCollection} then ${isInShownCollection()}
        else app.is_listed(${items.visibility}, ${items.saleState}) end and not ${isClosed}`,
      isClosed,
      isFree: sql<boolean>`(${items.visibility} = 'private' and ${saleStateNow} = 'available')`,
      // In all their turns, and not only in the last one.
      isBought: sql<boolean>`exists (select from app.sales where sales.item_id = ${offers.itemId}
        and sales.buyer_id = ${offers.buyerId} and not ${hasEnded})`,
      buyer: { handle: buyers.handle, displayName: buyers.displayName },
      seller: { handle: owners.handle, displayName: owners.displayName },
      ownerId: sellerAccounts.ownerUserId,
      hold: {
        id: reservations.id,
        expiresAt: reservations.expiresAt,
        isActive: sql<boolean>`${reservations.releasedAt} is null and ${isHeld}`,
        endedBecause: sql<ReleaseReason | null>`
          case when ${reservations.releasedAt} is null and ${isOver} then 'expired' else ${reservations.releaseReason} end`,
      },
      sale: {
        id: sale.id,
        state: sale.state,
        paymentState: sale.paymentState,
        payBy: sale.dueAt,
        problem: sale.paymentProblem,
        sellerCents: sale.sellerCents,
      },
      plan: sellerAccounts.plan,
      askingPriceCents: items.priceCents,
      handledBy: { handle: staff.handle, displayName: staff.displayName },
      threadId: threads.id,
    })
    .from(offers)
    .innerJoin(items, eq(items.id, offers.itemId))
    .innerJoin(buyers, eq(buyers.id, offers.buyerId))
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, offers.sellerId))
    .innerJoin(owners, eq(owners.id, sellerAccounts.ownerUserId))
    .leftJoin(staff, eq(staff.id, offers.sellerUserId))
    .leftJoin(reservations, eq(reservations.offerId, offers.id))
    .leftJoinLateral(sale, sql`true`)
    .leftJoin(threads, and(eq(threads.itemId, offers.itemId), eq(threads.buyerId, offers.buyerId)))
    .where(and(inArray(offers.id, [...offerIds]), isPartOfOffer(account)));

  const sellersOf = rows.filter(({ offer }) => offer.buyerId === account.id);
  const buyersOf = rows.filter(({ offer }) => offer.buyerId !== account.id);
  const [ofSellers, ofBuyers] = [
    await loadRatings(db, [...new Set(sellersOf.map((row) => row.ownerId))], 'seller'),
    await loadRatings(db, [...new Set(buyersOf.map(({ offer }) => offer.buyerId))], 'buyer'),
  ];
  const known = new Map(
    rows.map(({ offer, status, ...row }) => {
      // Whoever is both, because they joined the staff later, stays the buyer of their own offer.
      const you: DealSide = offer.buyerId === account.id ? 'buyer' : 'seller';
      const isSeller = you === 'seller';
      const isOwner =
        isSeller &&
        account.memberships.some((one) => one.sellerId === offer.sellerId && one.role === 'owner');
      const { hold } = row;
      const { inCollection } = offer;
      /** The owner of a card that was only shown has said that this buyer has it. */
      const hasIt = inCollection && hold?.endedBecause === 'sold';
      const seesItem = isSeller || row.isListed || row.isBought || hold?.isActive === true || hasIt;
      const isLate = hold?.endedBecause === 'expired' && row.isFree;
      const isMeeting =
        offer.channel === 'booth' &&
        !inCollection &&
        (status === 'open' || hold?.isActive === true);
      const view = {
        id: offer.id,
        you,
        other: isSeller
          ? { ...row.buyer, rating: ofBuyers.get(offer.buyerId) ?? null }
          : { ...row.seller, rating: ofSellers.get(row.ownerId) ?? null },
        itemId: seesItem && (isSeller || !inCollection) ? offer.itemId : null,
        title: offer.itemTitle,
        channel: offer.channel,
        inCollection,
        amountCents: offer.amountCents,
        currency: offer.currency,
        shippingPaidBy: offer.shippingPaidBy,
        shippingCents: offer.shippingCents,
        madeBy: offer.madeBy,
        status,
        expiredBecause: status === 'expired' ? (offer.expiredBecause ?? 'time') : null,
        expiresAt: offer.expiresAt,
        isYourTurn: status === 'open' && offer.madeBy !== you,
        parentOfferId: offer.parentOfferId,
        bidId: offer.bidId,
        hold,
        canBeDone: isSeller && inCollection && (hold?.isActive === true || isLate),
        sale: row.sale && {
          id: row.sale.id,
          state: row.sale.state,
          paymentState: paymentStateFor(you, row.sale.paymentState),
          payBy: row.sale.state === 'reserved' ? row.sale.payBy : null,
          problem: isSeller ? null : row.sale.problem,
        },
        youGetCents:
          isOwner && !inCollection ? (row.sale?.sellerCents ?? estimateOf(offer, row.plan)) : null,
        askingPriceCents: isSeller && !inCollection ? row.askingPriceCents : null,
        handledBy: isSeller ? row.handledBy : null,
        threadId: row.threadId,
        canWrite: !row.isClosed,
        createdAt: offer.createdAt,
      };
      const pictured = seesItem ? offer.itemId : null;
      return [offer.id, { view, pictured, meetsFor: isMeeting ? pictured : null }] as const;
    }),
  );
  const shown = [...known.values()].flatMap(({ pictured }) => pictured ?? []);
  const photos = await loadFronts({ db, storage, onUnavailable }, shown);
  const booths = Map.groupBy(
    await loadBoothsNow(
      db,
      [...known.values()].flatMap(({ meetsFor }) => meetsFor ?? []),
    ),
    ({ itemId }) => itemId,
  );
  const boothFor = (itemId: string | null) => {
    const [place, other] = itemId === null ? [] : (booths.get(itemId) ?? []);
    return place === undefined || other !== undefined ? null : { ...place.booth, show: place.show };
  };
  return offerIds.flatMap((id) => {
    const found = known.get(id);
    if (found === undefined) return [];
    const { view, pictured, meetsFor } = found;
    return [{ ...view, ...frontOf(photos, pictured), booth: boothFor(meetsFor) }];
  });
}

/** A payout can wait for months. The buyer must not learn that the seller cannot be paid. */
export function paymentStateFor(you: DealSide, paymentState: PaymentState): PaymentState {
  const isPayout = paymentState === 'payout_pending' || paymentState === 'paid_out';
  return you === 'buyer' && isPayout ? 'paid' : paymentState;
}

type SellerPlan = (typeof sellerAccounts.$inferSelect)['plan'];

/** What an online sale costs a seller with this plan. */
export function feesFor(plan: SellerPlan, charged: { priceCents: number; shippingCents: number }) {
  const { processing, plans } = businessConfig;
  return feesOf(charged, { processing, appFeeBps: plans[plan].appFeeBps });
}

/** What the seller would get if the offer were accepted now. */
function estimateOf(
  { channel, amountCents, shippingCents }: typeof offers.$inferSelect,
  plan: SellerPlan,
): number {
  if (channel === 'booth') return amountCents;
  const fees = feesFor(plan, { priceCents: amountCents, shippingCents });
  return amountCents + shippingCents - fees.processingCents - fees.appFeeCents;
}

export interface ViewDependencies {
  db: Reader;
  storage: PhotoStorage;
  onUnavailable: Parameters<typeof loadPublicPhotos>[3];
}

/** The front of each item, for frontOf(). */
export async function loadFronts(
  { db, storage, onUnavailable }: ViewDependencies,
  itemIds: readonly string[],
): Promise<Map<string, PublicPhoto>> {
  const wanted = { itemIds: [...new Set(itemIds)], kinds: ['front'] as const };
  const photos = await loadPublicPhotos(db, storage, wanted, onUnavailable);
  return new Map(photos.map((photo) => [photo.itemId, photo]));
}

/** The two fields that say it in an answer: the small picture, and where the card is in it. */
export function frontOf(fronts: ReadonlyMap<string, PublicPhoto>, itemId: string | null) {
  const front = itemId === null ? undefined : fronts.get(itemId);
  return { photo: front?.thumbnail ?? null, photoCut: front?.cut ?? null };
}

import {
  type Database,
  isHeld,
  items,
  offers,
  offerStatus,
  reservations,
  sales,
  sellerAccounts,
  threads,
  users,
} from '@app/db';
import {
  DEAL_SIDES,
  type DealSide,
  EXPIRED_BECAUSE,
  OFFER_CHANNELS,
  OFFER_STATES,
  RELEASE_REASONS,
  type ReleaseReason,
} from '@app/domain';
import type { PhotoStorage } from '@app/providers';
import { and, eq, inArray, or, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import type { LoadedAccount } from './accounts.ts';
import { buyers, isClosed, owners } from './contacts.ts';
import { centsSchema, publicSellerSchema } from './fields.ts';
import { loadPublicPhotos } from './photos.ts';

type Reader = Pick<Database, 'select'>;
type Account = Pick<LoadedAccount, 'id' | 'memberships'>;

const staff = alias(users, 'staff');

export const personSchema = publicSellerSchema.describe('The other side: the seller, or the buyer');

/** What both sides of an offer see. Nothing here says who works for the seller, or that others made offers. */
export const offerSchema = z
  .object({
    id: z.uuid(),
    you: z.enum(DEAL_SIDES).describe('Which side you are on'),
    other: personSchema,
    itemId: z
      .uuid()
      .nullable()
      .describe(
        'null for the buyer when the item is not public any more or the two cannot write to each other, ' +
          'unless they hold or bought it',
      ),
    title: z.string().describe('What the item was when the offer was made'),
    photo: z.string().nullable().describe('The front, small. The link works for an hour'),
    channel: z.enum(OFFER_CHANNELS).describe('booth: you meet and pay there. online: it is sent'),
    amountCents: centsSchema.describe('For the item, without shipping'),
    currency: z.literal('USD'),
    shippingPaidBy: z.enum(DEAL_SIDES).nullable().describe('null at a booth'),
    shippingCents: centsSchema.describe('What the buyer pays for shipping, on top of the amount'),
    madeBy: z.enum(DEAL_SIDES),
    status: z.enum(OFFER_STATES),
    expiredBecause: z.enum(EXPIRED_BECAUSE).nullable(),
    expiresAt: z.date(),
    isYourTurn: z
      .boolean()
      .describe(
        'You can accept, counter or decline it. When it is false and the offer is open, you can withdraw it',
      ),
    parentOfferId: z.uuid().nullable().describe('The offer that this one answers'),
    hold: z
      .object({
        id: z.uuid(),
        isActive: z.boolean(),
        expiresAt: z.date().nullable().describe('null = until it is paid'),
        endedBecause: z.enum(RELEASE_REASONS).nullable(),
      })
      .nullable()
      .describe('Only of an accepted offer. The item is held for the buyer while it is active'),
    saleId: z
      .uuid()
      .nullable()
      .describe(
        'The buyer has bought the item with this offer. Then it does not matter how the hold ended',
      ),
    askingPriceCents: centsSchema
      .nullable()
      .describe(
        'What the item costs now. Only for the seller, and null for the buyer or without a price',
      ),
    handledBy: publicSellerSchema
      .nullable()
      .describe(
        'Who of the seller made this offer or answered it. A block does not change it. Always null for the buyer',
      ),
    threadId: z.uuid().nullable().describe('The conversation about it'),
    createdAt: z.date(),
  })
  .meta({ id: 'Offer' });
export type OfferView = z.infer<typeof offerSchema>;

/** The offers that someone may see: their own, and those of the sellers that they work for. */
export const isPartOfOffer = (account: Account): SQL | undefined => {
  const sellerIds = account.memberships.map((membership) => membership.sellerId);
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
  const rows = await db
    .select({
      offer: offers,
      status: offerStatus,
      // A block hides it too, or the buyer could tell it from a seller who is suspended (D26).
      isListed: sql<boolean>`app.is_listed(${items.visibility}, ${items.saleState}) and not ${isClosed}`,
      isBought: sql<boolean>`${sales.buyerId} is not null and ${sales.buyerId} = ${offers.buyerId}`,
      buyer: { handle: buyers.handle, displayName: buyers.displayName },
      seller: { handle: owners.handle, displayName: owners.displayName },
      hold: {
        id: reservations.id,
        expiresAt: reservations.expiresAt,
        isActive: sql<boolean>`${reservations.releasedAt} is null and ${isHeld}`,
        endedBecause: sql<ReleaseReason | null>`
          case when ${reservations.releasedAt} is null and ${isOver} then 'expired' else ${reservations.releaseReason} end`,
      },
      saleId: sql<string | null>`case when ${sales.offerId} = ${offers.id} then ${sales.id} end`,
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
    // By item, which has at most one: whoever bought it sees it in all their turns, and it has an index.
    .leftJoin(sales, eq(sales.itemId, offers.itemId))
    .leftJoin(threads, and(eq(threads.itemId, offers.itemId), eq(threads.buyerId, offers.buyerId)))
    .where(and(inArray(offers.id, [...offerIds]), isPartOfOffer(account)));

  const known = new Map(
    rows.map(({ offer, status, ...row }) => {
      // Whoever is both, because they joined the staff later, stays the buyer of their own offer.
      const you: DealSide = offer.buyerId === account.id ? 'buyer' : 'seller';
      const isSeller = you === 'seller';
      const { hold } = row;
      const seesItem = isSeller || row.isListed || row.isBought || hold?.isActive === true;
      const view = {
        id: offer.id,
        you,
        other: isSeller ? row.buyer : row.seller,
        itemId: seesItem ? offer.itemId : null,
        title: offer.itemTitle,
        channel: offer.channel,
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
        hold,
        saleId: row.saleId,
        askingPriceCents: isSeller ? row.askingPriceCents : null,
        handledBy: isSeller ? row.handledBy : null,
        threadId: row.threadId,
        createdAt: offer.createdAt,
      };
      return [offer.id, view] as const;
    }),
  );
  const shown = [...known.values()].flatMap((view) => view.itemId ?? []);
  const photos = await loadThumbnails({ db, storage, onUnavailable }, shown);
  return offerIds.flatMap((id) => {
    const view = known.get(id);
    if (view === undefined) return [];
    return [{ ...view, photo: view.itemId === null ? null : (photos.get(view.itemId) ?? null) }];
  });
}

export interface ViewDependencies {
  db: Reader;
  storage: PhotoStorage;
  onUnavailable: Parameters<typeof loadPublicPhotos>[3];
}

/** The small picture of the front of each item. */
export async function loadThumbnails(
  { db, storage, onUnavailable }: ViewDependencies,
  itemIds: readonly string[],
): Promise<Map<string, string>> {
  const wanted = { itemIds: [...new Set(itemIds)], kinds: ['front'] as const };
  const photos = await loadPublicPhotos(db, storage, wanted, onUnavailable);
  return new Map(photos.map(({ itemId, thumbnail }) => [itemId, thumbnail]));
}

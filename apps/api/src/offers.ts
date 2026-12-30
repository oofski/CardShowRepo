import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import {
  allowsOffers,
  closeOffers,
  type Database,
  endHold,
  endOffers,
  isInShownCollection,
  items,
  type JobSender,
  lockItem,
  offers,
  publicBooths,
  reservations,
  sales,
  sellerAccounts,
  sellerMembers,
  tell,
  type Transaction,
  writeAudit,
} from '@app/db';
import {
  dealNews,
  type DealSide,
  mayAnswer,
  offerAfter,
  type OfferChannel,
  type OfferEvent,
  saleStateAfter,
} from '@app/domain';
import type { PaymentProvider } from '@app/providers';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  ne,
  not,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { alias, unionAll } from 'drizzle-orm/pg-core';

import { answersFor, type LoadedAccount } from './accounts.ts';
import { findAddress } from './addresses.ts';
import { lockPair, openThread, refuseIfClosed } from './contacts.ts';
import { isPartOfOffer } from './deal-views.ts';
import { loadTitle } from './deals.ts';
import { badField, HttpError, paymentsOff } from './errors.ts';
import { idFor } from './ids.ts';
import { isAtBooth, listing, loadListing } from './listings.ts';
import { findPublicItem, noSuchListing } from './messages.ts';
import { comesAfter, cutPage, microsecondsOf } from './pages.ts';
import { listCards } from './payment-methods.ts';
import { findShownCard } from './public-collections.ts';
import { beginSale, cancelSale, countWaitingSales } from './sales.ts';

type OfferRow = typeof offers.$inferSelect;

const REFUSALS = {
  own_item: 'Nobody can buy from a seller account that they belong to',
  coming_soon: 'This item is not for sale yet',
  removed: 'We have taken this item down',
  on_hold: 'This item is on hold',
  show_not_on: 'This item is not at a show at the moment',
  not_sold_online: 'This item is not sold online',
  above_price: 'An offer cannot be higher than the price',
  for_sale: 'This card is for sale. Make your offer on its page',
  no_offers: 'The owner takes no offers for this card at the moment',
  offer_open: 'You already have an open offer for this item',
  too_many_offers: 'You have too many open offers',
  offer_closed: 'This offer is not open any more',
  not_your_turn: 'Only the other side can do this',
  hold_over: 'This hold has already ended',
  address_required: 'Save the address first where the card is sent',
  buyer_not_ready: 'The buyer cannot get the card at the moment. Write to them',
  too_small: 'This is less than a card payment can be',
  too_large: 'This is more than a card payment can be',
  own_bid: 'This is your own bid',
  mixed_names: 'Your open bids are either all with your name or all without it',
  bid_open: 'You already have an open bid for this',
  bid_closed: 'This bid is not open any more',
  other_card: 'This item is not what the bid is for',
  bidder_not_ready: 'This bid cannot be accepted at the moment',
  pay_first: 'Pay for what you have bought first',
  bids_paused: 'Several of your purchases were not paid. You can bid again later',
  accepting_paused:
    'Several of your sales from bids came to nothing. You can accept bids again later',
  too_many_bids: 'You have too many open bids',
  bids_too_high: 'All your open bids together are too high',
  listed_for_less: 'Someone sells this for the same or less. Make them an offer',
  no_barcode: 'Nobody can bid on a box without a barcode',
};
export const refused = (code: keyof typeof REFUSALS) => new HttpError(409, code, REFUSALS[code]);

/** The same for what does not exist and for what the caller may not know about. */
export const noSuch = (what: 'offer' | 'hold') =>
  new HttpError(404, 'not_found', `There is no such ${what}`);

const { windows } = businessConfig;
const OFFER_MINUTES = { booth: windows.boothOfferMinutes, online: windows.onlineOfferMinutes };
const inMinutes = (minutes: number) => sql<Date>`now() + make_interval(mins => ${minutes})`;

/** What one side proposes. All of it: nothing is taken over from the offer that a counteroffer answers. */
export interface Terms {
  clientId?: string | undefined;
  amountCents: number;
  shippingPaidBy?: DealSide | undefined;
  shippingCents?: number | undefined;
}

/** A card of someone else is as unknown as one that does not exist. */
export async function hasCard(payments: PaymentProvider, account: LoadedAccount, cardRef: string) {
  return (await listCards(payments, account)).some(({ id }) => id === cardRef);
}

/**
 * The card for a new offer, or null at a booth. It is checked here, before the transaction, because nothing asks
 * the provider inside of one.
 */
export async function cardForOffer(
  db: Reader,
  payments: PaymentProvider,
  account: LoadedAccount,
  itemId: string,
  offer: {
    channel: OfferChannel;
    clientId?: string | undefined;
    paymentMethodId?: string | undefined;
  },
): Promise<string | null> {
  const { channel, clientId, paymentMethodId } = offer;
  if (channel === 'booth') {
    if (paymentMethodId !== undefined) throw badField('/paymentMethodId', 'not_at_a_booth');
    return null;
  }
  if (!payments.isOn) throw paymentsOff();
  if (paymentMethodId === undefined) throw badField('/paymentMethodId', 'required');
  // A phone that sends its offer again gets it back, although the card can be gone since.
  const isRepeated = await isSaved(db, newId(account, itemId, clientId));
  if (!isRepeated && !(await hasCard(payments, account, paymentMethodId))) {
    throw badField('/paymentMethodId', 'unknown');
  }
  return paymentMethodId;
}

/**
 * The card of a buyer who answers an online offer: the one they name now, or that of their offer before. Checked
 * before the transaction too. null = this answer needs none.
 */
export async function cardForAnswer(
  db: Reader,
  payments: PaymentProvider,
  account: LoadedAccount,
  offerId: string,
  paymentMethodId: string | undefined,
): Promise<string | null> {
  const before = alias(offers, 'before');
  const [found] = await db
    .select({ offer: offers, usualCard: before.paymentMethodRef })
    .from(offers)
    .leftJoin(before, eq(before.id, offers.parentOfferId))
    .where(and(eq(offers.id, offerId), isPartOfOffer(account)));
  if (found === undefined) throw noSuch('offer');
  const { offer, usualCard } = found;
  const side = sideOf(account, offer);
  if (paymentMethodId !== undefined) {
    if (offer.channel === 'booth') throw badField('/paymentMethodId', 'not_at_a_booth');
    if (side === 'seller') throw badField('/paymentMethodId', 'not_for_the_seller');
  }
  const isTheirTurn = side === 'buyer' && offer.madeBy === 'seller' && offer.status === 'open';
  if (offer.channel === 'booth' || !isTheirTurn) return null;
  if (!payments.isOn) throw paymentsOff(); // before we ask for another card, which nobody can save now
  const cardRef = paymentMethodId ?? usualCard;
  if (cardRef === null || !(await hasCard(payments, account, cardRef))) {
    throw badField('/paymentMethodId', paymentMethodId === undefined ? 'required' : 'unknown');
  }
  return cardRef;
}

/** Nothing asks the provider inside a transaction, so this is all that one gets of it. */
type PaymentSwitch = Pick<PaymentProvider, 'isOn'>;

/** isNew: false when the phone had sent it before. */
export interface SentOffer {
  offerId: string;
  isNew: boolean;
}

/**
 * Makes the first offer of a negotiation. The page of the listing or of the collection is asked first, so a refusal
 * never says more about an item than everyone can see there.
 */
export async function createOffer(
  tx: Transaction,
  account: LoadedAccount,
  itemId: string,
  {
    channel,
    inCollection = false,
    ...terms
  }: Terms & {
    channel: OfferChannel;
    inCollection?: boolean | undefined;
  },
  cardRef: string | null,
): Promise<SentOffer> {
  const { amountCents } = terms;
  const shipping = shippingOf(channel, terms);
  const offerId = newId(account, itemId, terms.clientId);
  if (await isSaved(tx, offerId)) return { offerId, isNew: false };
  // Before anything takes a lock, so that a private item answers as fast as one that does not exist.
  const found = await (inCollection ? findShownCard : findPublicItem)(tx, itemId);
  if (found === undefined) throw noSuchListing();
  await lockPair(tx, account.id, found.ownerId, 'shared');
  const item = await lockItem(tx, itemId);
  if (item === undefined) throw noSuchListing();
  if (await isSaved(tx, offerId)) return { offerId, isNew: false }; // the same request, while we waited

  if (inCollection) await refuseShown(tx, account.id, item);
  else await refuseListed(tx, account.id, item, { channel, amountCents, ...shipping });
  const ofBuyer = and(eq(offers.buyerId, account.id), isOpen);
  if ((await tx.$count(offers, and(ofBuyer, eq(offers.itemId, item.id)))) > 0) {
    throw refused('offer_open');
  }
  await lockOffersOf(tx, account.id);
  if ((await tx.$count(offers, ofBuyer)) >= businessConfig.openOffersPerBuyer) {
    throw refused('too_many_offers');
  }

  const itemTitle = await loadTitle(tx, item.id);
  if (itemTitle === undefined) throw new Error('A listed item has no name');
  const two = { itemId: item.id, sellerId: item.sellerId, buyerId: account.id };
  const offer = { id: offerId, ...two, itemTitle, channel, inCollection, amountCents, ...shipping };
  await insertOffer(tx, account.id, { ...offer, madeBy: 'buyer', paymentMethodRef: cardRef });
  await openThread(tx, { ...two, about: itemTitle });
  return { offerId, isNew: true };
}

/** Why nobody can offer this for an item that is for sale. The caller holds it. */
async function refuseListed(
  tx: Transaction,
  buyerId: string,
  item: typeof items.$inferSelect,
  {
    channel,
    amountCents,
    shippingCents,
  }: Pick<OfferRow, 'channel' | 'amountCents' | 'shippingCents'>,
): Promise<void> {
  const { price, isOnHold, ships } = await loadListing(tx, item.id);
  await refuseTheseTwo(tx, buyerId, item.sellerId);
  if (price.state === 'coming_soon') throw refused('coming_soon');
  if (isOnHold) throw refused('on_hold');
  if (channel === 'booth' && !(await isAtShowNow(tx, item.id))) throw refused('show_not_on');
  if (channel === 'online' && !ships) throw refused('not_sold_online');
  if (price.cents !== null && amountCents > price.cents) throw refused('above_price');
  if (channel === 'online') {
    refuseCharge(amountCents + shippingCents);
    if ((await findAddress(tx, buyerId)) === undefined) throw refused('address_required');
  }
}

/**
 * The same for a card that is only shown in a collection. It is read again here, because whoever switches offers off
 * waits for the item too. One answer for "off", "on hold" and "coming soon": nobody learns that somebody has agreed on it.
 */
async function refuseShown(
  tx: Transaction,
  buyerId: string,
  { id, sellerId, visibility, saleState }: typeof items.$inferSelect,
): Promise<void> {
  const [card] = await tx
    .select({ isShown: isInShownCollection(), takesOffers: allowsOffers() })
    .from(items)
    .where(eq(items.id, id));
  if (!card?.isShown) throw noSuchListing();
  await refuseTheseTwo(tx, buyerId, sellerId);
  if (visibility === 'live' || visibility === 'next_show') throw refused('for_sale');
  if (!card.takesOffers || saleState !== 'available') throw refused('no_offers');
}

/**
 * Offers of one buyer for several items wait for each other, so that they can be counted. Take it after the item:
 * whoever has it waits for no item and no person.
 */
export async function lockOffersOf(tx: Transaction, buyerId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`offers of ${buyerId}`}, 0))`,
  );
}

/** Closes an offer and makes a new one with other terms and a full new time. */
export async function counterOffer(
  tx: Transaction,
  payments: PaymentSwitch,
  account: LoadedAccount,
  parentOfferId: string,
  terms: Terms,
  cardRef: string | null,
): Promise<SentOffer> {
  const { amountCents } = terms;
  const { offer, item, side } = await lockOffer(tx, account, parentOfferId);
  const offerId = newId(account, parentOfferId, terms.clientId);
  if (await isSaved(tx, offerId)) return { offerId, isNew: false };

  const { itemId, sellerId, buyerId, itemTitle, channel, inCollection } = offer;
  const shipping = shippingOf(channel, terms);
  refuseAnswer(offer, side, 'countered');
  await refuseDeal(tx, payments, offer);
  // A card that is only shown can have a price in the shop of its owner. The refusal would tell it.
  if (!inCollection && item.priceCents !== null && amountCents > item.priceCents) {
    throw refused('above_price');
  }
  if (channel === 'online') refuseCharge(amountCents + shipping.shippingCents);
  // While we waited for the item its time can have run out, and then the buyer may have made another one instead.
  await lockOffersOf(tx, buyerId);
  const isOnTime = gt(offers.expiresAt, sql`clock_timestamp()`);
  if ((await tx.$count(offers, and(eq(offers.id, parentOfferId), isOnTime))) === 0) {
    throw refused('offer_closed');
  }
  const sellerUserId = side === 'seller' ? { sellerUserId: account.id } : {};
  await endOffers(tx, account.id, eq(offers.id, parentOfferId), {
    status: 'countered',
    ...sellerUserId,
  });
  await insertOffer(tx, account.id, {
    id: offerId,
    parentOfferId,
    itemId,
    sellerId,
    buyerId,
    itemTitle,
    channel,
    inCollection,
    amountCents,
    ...shipping,
    madeBy: side,
    paymentMethodRef: cardRef,
    ...sellerUserId,
  });
  return { offerId, isNew: true };
}

/**
 * Holds the item for the buyer (DEAL-8). Everyone else who made an offer for it is out. Online the card of the
 * buyer is charged at once, by a job.
 *
 * @param cardRef of a buyer who accepts: see cardForAnswer().
 */
export async function acceptOffer(
  tx: Transaction,
  { jobs, payments }: { jobs: JobSender; payments: PaymentSwitch },
  account: LoadedAccount,
  offerId: string,
  cardRef: string | null,
): Promise<void> {
  const { offer, item, side } = await lockOffer(tx, account, offerId);
  if (isRepeated(offer, side, 'accepted')) return;
  refuseAnswer(offer, side, 'accepted');
  await refuseDeal(tx, payments, offer);
  const saleState = saleStateAfter(item.saleState, 'offer_accepted');
  if (saleState === undefined) throw refused('on_hold');
  const isOnline = offer.channel === 'online';
  const shipTo = isOnline ? await findAddress(tx, offer.buyerId) : undefined;
  if (isOnline) refuseCharge(offer.amountCents + offer.shippingCents);
  if (isOnline && shipTo === undefined) {
    // The seller does not learn what is missing.
    throw refused(side === 'buyer' ? 'address_required' : 'buyer_not_ready');
  }

  await endOffers(tx, account.id, eq(offers.id, offerId), {
    status: 'accepted',
    ...(side === 'seller' && { sellerUserId: account.id }),
  });
  await holdItem(tx, account.id, item, offer, saleState);
  if (shipTo === undefined) return;
  // Whoever made the offer has agreed to it before: someone of the seller, or the buyer with their card.
  const [soldBy, card] =
    side === 'seller' ? [account.id, offer.paymentMethodRef] : [offer.sellerUserId, cardRef];
  if (soldBy === null || card === null) throw new Error('Nobody sells it, or nobody pays');
  const isAnonymous = businessConfig.feed.buyersAnonymousAtFirst;
  const sale = { offer, soldBy, shipToId: shipTo.id, cardRef: card, isAnonymous };
  await beginSale(tx, jobs, sale, account.id);
}

/**
 * What follows on every accepted offer, also on one that comes from a bid: the item is held for the buyer, and
 * all open offers for it are out. The buyer of a bid can have one of them. The caller holds the item.
 */
export async function holdItem(
  tx: Transaction,
  actorId: string,
  item: typeof items.$inferSelect,
  { id: offerId, buyerId, amountCents, channel, inCollection }: OfferRow,
  saleState: NonNullable<ReturnType<typeof saleStateAfter>>,
): Promise<void> {
  await closeOffers(tx, actorId, eq(offers.itemId, item.id), 'other_accepted', buyerId);
  const reservationId = randomUUID();
  const { boothHoldMinutes, collectionHoldMinutes } = windows;
  await tx.insert(reservations).values({
    id: reservationId,
    itemId: item.id,
    buyerId,
    offerId,
    // Online the payment decides, and not the clock.
    expiresAt:
      channel === 'online'
        ? null
        : inMinutes(inCollection ? collectionHoldMinutes : boothHoldMinutes),
  });
  await tx.update(items).set({ saleState }).where(eq(items.id, item.id));
  await writeAudit(tx, {
    actorId,
    action: 'item.reserved',
    entity: 'item',
    entityId: item.id,
    before: { saleState: item.saleState },
    after: { saleState, reservationId, offerId, buyerId, amountCents },
  });
}

/** Declining and withdrawing always work, also between people who may not have anything to do any more. */
export async function endOffer(
  tx: Transaction,
  account: LoadedAccount,
  offerId: string,
  status: 'declined' | 'withdrawn',
): Promise<void> {
  const { offer, side } = await lockOffer(tx, account, offerId);
  if (isRepeated(offer, side, status)) return;
  refuseAnswer(offer, side, status);
  await endOffers(tx, account.id, eq(offers.id, offerId), {
    status,
    ...(side === 'seller' && { sellerUserId: account.id }),
  });
}

/** Either side ends a hold early, and with it an online sale. Gives back the offer that it came from. */
export async function cancelHold(
  tx: Transaction,
  jobs: JobSender,
  account: LoadedAccount,
  reservationId: string,
): Promise<string> {
  const isThis = eq(reservations.id, reservationId);
  const [found] = await tx
    .select({
      itemId: offers.itemId,
      offerId: offers.id,
      buyerId: offers.buyerId,
      saleId: sales.id,
    })
    .from(reservations)
    .innerJoin(offers, eq(offers.id, reservations.offerId))
    .leftJoin(sales, and(eq(sales.offerId, offers.id), eq(sales.channel, 'online')))
    .where(and(isThis, isPartOfOffer(account)));
  if (found === undefined) throw noSuch('hold');
  if (found.saleId !== null) {
    await cancelSale(tx, jobs, account, found.saleId);
    return found.offerId;
  }
  const item = await lockItem(tx, found.itemId);
  const [hold] = await tx.select().from(reservations).where(isThis); // as it is after the wait
  if (item === undefined || hold === undefined) throw noSuch('hold');

  const reason = `cancelled_by_${sideOf(account, found)}` as const;
  if (hold.releaseReason === reason) return found.offerId;
  const saleState = saleStateAfter(item.saleState, 'hold_ended');
  if (hold.releasedAt !== null || saleState === undefined) throw refused('hold_over');
  await endHold(tx, item.id, () => reason);
  await tx.update(items).set({ saleState }).where(eq(items.id, item.id));
  await writeAudit(tx, {
    actorId: account.id,
    action: 'item.released',
    entity: 'item',
    entityId: item.id,
    before: { saleState: item.saleState },
    after: { saleState, reservationId, reason },
  });
  return found.offerId;
}

/**
 * The owner of a card that was only shown says that the buyer has it, so it leaves the collection. Gives back the offer.
 *
 * It makes no sale. What two people have settled between them is no proof that anybody has paid, so it is in no price
 * that others read, and in no report. The end of a hold as "sold" is news for nobody else, so the buyer hears of it here:
 * it must not happen behind their back.
 *
 * The hold can be over by the clock: they needed longer, and nobody else has the card. As at a table, see findBuyer().
 * canBeDone in loadOffers() has the same rule.
 */
export async function finishHold(
  tx: Transaction,
  account: LoadedAccount,
  reservationId: string,
): Promise<string> {
  const isThis = eq(reservations.id, reservationId);
  const [found] = await tx
    .select({ itemId: offers.itemId, offerId: offers.id, buyerId: offers.buyerId })
    .from(reservations)
    .innerJoin(offers, eq(offers.id, reservations.offerId))
    .where(and(isThis, eq(offers.inCollection, true), isPartOfOffer(account)));
  if (found === undefined) throw noSuch('hold');
  if (sideOf(account, found) === 'buyer') throw refused('not_your_turn');
  const item = await lockItem(tx, found.itemId);
  const [hold] = await tx.select().from(reservations).where(isThis); // as it is after the wait
  if (item === undefined || hold === undefined) throw noSuch('hold');

  const { offerId, buyerId } = found;
  if (hold.releaseReason === 'sold') return offerId;
  const saleState = saleStateAfter(item.saleState, 'handed_over');
  const isLate =
    hold.releaseReason === 'expired' &&
    item.saleState === 'available' &&
    item.visibility === 'private';
  if ((hold.releasedAt !== null && !isLate) || saleState === undefined) throw refused('hold_over');
  if (isLate) {
    await tx.update(reservations).set({ releaseReason: 'sold' }).where(isThis);
    // It took offers again meanwhile, also from the same buyer.
    await closeOffers(tx, account.id, eq(offers.itemId, item.id), 'other_accepted', buyerId);
  } else await endHold(tx, item.id, () => 'sold');
  await tx
    .update(items)
    .set({ saleState, version: item.version + 1 })
    .where(eq(items.id, item.id));
  await writeAudit(tx, {
    actorId: account.id,
    action: 'item.handed_over',
    entity: 'item',
    entityId: item.id,
    before: { saleState: item.saleState },
    after: { saleState, reservationId, offerId, buyerId },
  });
  const about = { kind: 'hold_ended', groupId: item.id, refId: offerId, by: account.id } as const;
  await tell(tx, dealNews(about, ['buyer'], { sellerId: item.sellerId, buyerId }));
  return offerId;
}

/** Whoever is both, because they joined the staff later, stays the buyer of their own offer. */
const sideOf = (account: LoadedAccount, offer: Pick<OfferRow, 'buyerId'>): DealSide =>
  offer.buyerId === account.id ? 'buyer' : 'seller';

/**
 * An offer with its item, as they are once nobody else can change them. What is read before the lock only
 * says whom to wait for.
 */
async function lockOffer(tx: Transaction, account: LoadedAccount, offerId: string) {
  const [found] = await tx
    .select({
      itemId: offers.itemId,
      buyerId: offers.buyerId,
      ownerId: sellerAccounts.ownerUserId,
    })
    .from(offers)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, offers.sellerId))
    .where(and(eq(offers.id, offerId), isPartOfOffer(account)));
  if (found === undefined) throw noSuch('offer');
  await lockPair(tx, found.buyerId, found.ownerId, 'shared');
  const item = await lockItem(tx, found.itemId);
  const [offer] = await tx.select().from(offers).where(eq(offers.id, offerId));
  if (item === undefined || offer === undefined) throw noSuch('offer');
  return { item, offer, side: sideOf(account, offer) };
}

type Answer = Exclude<OfferEvent, 'expired'>;

/** A phone that got no answer sends the same again. Then nothing changes. */
const isRepeated = (offer: OfferRow, side: DealSide, event: Answer) =>
  offer.status === event && mayAnswer(event, offer.madeBy, side);

function refuseAnswer(offer: OfferRow, side: DealSide, event: Answer): void {
  if (offerAfter(offer.status, event) === undefined) throw refused('offer_closed');
  if (!mayAnswer(event, offer.madeBy, side)) throw refused('not_your_turn');
}

/** What can be in the way of a deal by now, although the offer is still open. */
async function refuseDeal(
  tx: Transaction,
  payments: PaymentSwitch,
  offer: OfferRow,
): Promise<void> {
  await refuseTheseTwo(tx, offer.buyerId, offer.sellerId);
  if (offer.inCollection) {
    const isThis = eq(items.id, offer.itemId);
    const [card] = await tx.select({ takesOffers: allowsOffers() }).from(items).where(isThis);
    if (!card?.takesOffers) throw refused('offer_closed');
  }
  if (offer.channel === 'booth') return;
  if (!payments.isOn) throw paymentsOff();
  // The seller can lose the payout check without changing the item.
  if (!(await loadListing(tx, offer.itemId)).ships) throw refused('not_sold_online');
}

/** What the payment provider would refuse, with the shipping. */
export function refuseCharge(chargeCents: number): void {
  const { smallestChargeCents, largestChargeCents } = businessConfig.payments;
  if (chargeCents < smallestChargeCents) throw refused('too_small');
  if (chargeCents > largestChargeCents) throw refused('too_large');
}

/** The caller has locked the pair before the item, so refuseIfClosed does not wait here. */
async function refuseTheseTwo(tx: Transaction, buyerId: string, sellerId: string): Promise<void> {
  const isMember = and(eq(sellerMembers.sellerId, sellerId), eq(sellerMembers.userId, buyerId));
  if ((await tx.$count(sellerMembers, isMember)) > 0) throw refused('own_item');
  await refuseIfClosed(tx, buyerId, sellerId);
}

/** Whether a show is on at which everyone can see the item at the booth. The view leaves out what is over. */
async function isAtShowNow(tx: Transaction, itemId: string): Promise<boolean> {
  const [found] = await tx
    .select({ id: publicBooths.id })
    .from(listing)
    .innerJoin(publicBooths, isAtBooth)
    .where(and(eq(listing.itemId, itemId), lte(publicBooths.startsAt, sql`now()`)))
    .limit(1);
  return found !== undefined;
}

/** Refuses what the database would refuse too, because Postgres then writes the row into its log. */
function shippingOf(channel: OfferChannel, { shippingPaidBy, shippingCents }: Terms) {
  if (channel === 'booth') {
    if (shippingPaidBy !== undefined) throw badField('/shippingPaidBy', 'not_at_a_booth');
    if (shippingCents !== undefined) throw badField('/shippingCents', 'not_at_a_booth');
    return { shippingPaidBy: null, shippingCents: 0 };
  }
  const paidBy = shippingPaidBy ?? 'seller'; // DEAL-4
  if (paidBy === 'buyer' && shippingCents === undefined) {
    throw badField('/shippingCents', 'required');
  }
  if (paidBy === 'seller' && shippingCents !== undefined) {
    throw badField('/shippingCents', 'only_when_the_buyer_pays');
  }
  return { shippingPaidBy: paidBy, shippingCents: shippingCents ?? 0 };
}

/** @param about the item, or the offer that this one answers. One id of a phone can be used for each. */
const newId = (account: LoadedAccount, about: string, clientId: string | undefined) =>
  clientId === undefined ? randomUUID() : idFor(`${account.id}:${about}`, clientId);

const isSaved = async (db: Pick<Database, '$count'>, offerId: string) =>
  (await db.$count(offers, eq(offers.id, offerId))) > 0;

/** The other side learns of it. The caller holds the item, and has checked that the offer fits. */
async function insertOffer(
  tx: Transaction,
  actorId: string,
  offer: Omit<typeof offers.$inferInsert, 'expiresAt'> & { id: string },
): Promise<void> {
  const minutes = offer.inCollection
    ? windows.collectionOfferMinutes
    : OFFER_MINUTES[offer.channel];
  await tx.insert(offers).values({ ...offer, expiresAt: inMinutes(minutes) });
  const { id, itemTitle: _itemTitle, paymentMethodRef: _paymentMethodRef, ...after } = offer;
  await writeAudit(tx, { actorId, action: 'offer.created', entity: 'offer', entityId: id, after });
  const kind = offer.parentOfferId ? 'offer_countered' : 'offer_received';
  const about = { kind, groupId: offer.itemId, refId: id, by: actorId } as const;
  await tell(tx, dealNews(about, [offer.madeBy === 'buyer' ? 'seller' : 'buyer'], offer));
}

/** The same as offerStatus = 'open', in a form that has an index. */
export const isOpen = and(eq(offers.status, 'open'), gt(offers.expiresAt, sql`now()`));

type Reader = Pick<Database, 'select' | 'execute' | '$count'>;

/** The ids of a whole negotiation, oldest first: up to its first offer, and from there to the last one. */
export async function findTurns(db: Reader, offerId: string): Promise<string[]> {
  const { rows } = await db.execute<{ id: string }>(sql`
    with recursive up as (
      select id, parent_offer_id from app.offers where id = ${offerId}
      union all
      select o.id, o.parent_offer_id from app.offers o join up on o.id = up.parent_offer_id
    ), turns as (
      select id, 1 as number from up where parent_offer_id is null
      union all
      select o.id, turns.number + 1 from app.offers o join turns on o.parent_offer_id = turns.id
    )
    select id from turns order by number`);
  return rows.map((row) => row.id);
}

export interface DealFilter {
  /** pending: open, or accepted and still held. closed: everything else. */
  tab: 'pending' | 'closed';
  as?: DealSide | undefined;
  /** One of the sellers that the account works for. */
  sellerId?: string | undefined;
  after?: string | undefined;
  limit: number;
}

/**
 * A page of negotiations, newest first, each by its last turn. Buying, and each seller, is a query of its own:
 * only then an index has them in this order, also for someone who has had 100,000 offers.
 */
export async function findDeals(
  db: Reader,
  account: LoadedAccount,
  { tab, as, sellerId, after, limit }: DealFilter,
): Promise<{
  offerIds: string[];
  waiting: number;
  paymentProblems: number;
  waitingSales: number;
  next: string | null;
}> {
  const isBuyer = eq(offers.buyerId, account.id);
  const parts: { where: SQL | undefined; answers: DealSide }[] = [];
  if (as !== 'seller' && sellerId === undefined) parts.push({ where: isBuyer, answers: 'seller' });
  if (as !== 'buyer') {
    for (const membership of answersFor(account)) {
      if (sellerId !== undefined && membership.sellerId !== sellerId) continue;
      const isSeller = and(eq(offers.sellerId, membership.sellerId), not(isBuyer));
      parts.push({ where: isSeller, answers: 'buyer' });
    }
  }

  const found: { id: string; microseconds: string }[] = [];
  let waiting = 0;
  for (const { where, answers } of parts) {
    waiting += await db.$count(offers, and(where, isOpen, eq(offers.madeBy, answers)));
    const pending = findPending(db, where);
    const rows = await db
      .select({ id: offers.id, microseconds: microsecondsOf(offers.createdAt) })
      .from(offers)
      .where(
        and(
          where,
          ne(offers.status, 'countered'),
          tab === 'pending' ? inArray(offers.id, pending) : notInArray(offers.id, pending),
          comesAfter(offers.createdAt, offers.id, after),
        ),
      )
      .orderBy(desc(offers.createdAt), desc(offers.id))
      .limit(limit + 1);
    found.push(...rows);
  }
  // As Postgres sorts them. All these times have the same number of digits.
  const placeOf = ({ microseconds, id }: (typeof found)[number]) => `${microseconds}|${id}`;
  found.sort((a, b) => (placeOf(a) < placeOf(b) ? 1 : -1));
  const { rows, next } = cutPage(found, limit, (offer) => offer);
  const isUnpaid = and(eq(sales.buyerId, account.id), eq(sales.paymentState, 'failed'));
  const paymentProblems = await db.$count(sales, isUnpaid);
  const waitingSales = await countWaitingSales(db, account);
  return { offerIds: rows.map(({ id }) => id), waiting, paymentProblems, waitingSales, next };
}

/** An accepted offer whose hold nobody has ended. The clock can have. */
const isHolding = and(
  eq(offers.status, 'accepted'), // always so, and only with it Postgres can use the indexes of offers
  isNull(reservations.releasedAt),
);

/** What still runs: open offers, and accepted ones whose hold has not ended. See isHeld for the second part. */
function findPending(db: Reader, where: SQL | undefined) {
  const holds = and(
    isHolding,
    or(isNull(reservations.expiresAt), gt(reservations.expiresAt, sql`now()`)),
  );
  return unionAll(
    db.select({ id: offers.id }).from(offers).where(and(where, isOpen)),
    db
      .select({ id: offers.id })
      .from(reservations)
      .innerJoin(offers, eq(offers.id, reservations.offerId))
      .where(and(where, holds)),
  );
}

/** Offers and holds, by their end. The number is of all of them, also of those that are not in the ids. */
interface Waiting {
  offerIds: string[];
  count: number;
}

/**
 * What waits for somebody as a buyer and for their own collection, what of theirs waits for others, and how many offers
 * wait in the shops that they work for. Together they have every open offer that findDeals() counts, and each one once.
 *
 * A purchase that is being paid waits for nobody. One whose payment has failed waits for the buyer.
 */
export async function findWaiting(
  db: Reader,
  account: LoadedAccount,
  collectionId: string | undefined,
  { offers: most, theirs: mostTheirs }: { offers: number; theirs: number },
): Promise<{ yours: Waiting; theirs: Waiting; inShop: number }> {
  const isBuyer = eq(offers.buyerId, account.id);
  // Whoever has a shop keeps the collection in it. Everything else there is about the shop.
  const isCollector = collectionId !== undefined && collectionId === account.collector?.sellerId;
  const isOfCollection =
    collectionId === undefined
      ? sql`false`
      : and(eq(offers.sellerId, collectionId), isCollector ? undefined : offers.inCollection);
  const isOwn = or(isBuyer, and(isOfCollection, not(isBuyer)));
  const isTheirTurn = sql`${offers.madeBy} = case when ${isBuyer} then 'seller' else 'buyer' end`;
  const byEnd = async (found: SQL, limit: number): Promise<Waiting> => {
    const { rows } = await db.execute<{ id: string; count: number }>(
      sql`select id, (count(*) over ())::int as count from (${found}) found order by ends, id limit ${limit}`,
    );
    return { offerIds: rows.map(({ id }) => id), count: rows[0]?.count ?? 0 };
  };
  const openOnes = (turn: SQL) => sql`
    select ${offers.id}, ${offers.expiresAt} as ends from ${offers} where ${and(isOwn, isOpen, turn)}`;
  const isUnpaid = and(isBuyer, eq(sales.paymentState, 'failed'));
  const holds = sql`
    select ${offers.id}, coalesce(${reservations.expiresAt}, ${sales.dueAt}) as ends
    from ${reservations} join ${offers} on ${offers.id} = ${reservations.offerId}
    left join ${sales} on ${sales.offerId} = ${offers.id} and ${sales.channel} = 'online'
    where ${and(isOwn, isHolding, or(gt(reservations.expiresAt, sql`now()`), isUnpaid))}`;
  const yours = await byEnd(sql`${openOnes(isTheirTurn)} union all ${holds}`, most);
  const theirs = await byEnd(openOnes(sql`not ${isTheirTurn}`), mostTheirs);
  const shopIds = account.memberships.map(({ sellerId }) => sellerId);
  const inShop =
    shopIds.length === 0
      ? 0
      : await db.$count(
          offers,
          and(
            inArray(offers.sellerId, shopIds),
            not(isBuyer),
            sql`not coalesce(${isOfCollection}, false)`,
            isOpen,
            eq(offers.madeBy, 'buyer'),
          ),
        );
  return { yours, theirs, inShop };
}

/** What is on hold for somebody at a booth now, the one that ends first on top. They cannot have many: each was an offer. */
export async function findHoldsOf(db: Reader, buyerId: string): Promise<string[]> {
  const found = await db
    .select({ id: offers.id })
    .from(reservations)
    .innerJoin(offers, eq(offers.id, reservations.offerId))
    .where(
      and(
        eq(offers.buyerId, buyerId),
        eq(offers.channel, 'booth'),
        eq(offers.inCollection, false),
        isHolding,
        gt(reservations.expiresAt, sql`now()`),
      ),
    )
    .orderBy(asc(reservations.expiresAt), asc(offers.id));
  return found.map(({ id }) => id);
}

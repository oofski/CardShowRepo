import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import {
  closeOffers,
  type Database,
  endHold,
  endOffers,
  items,
  lockItem,
  offers,
  publicBooths,
  reservations,
  sellerAccounts,
  sellerMembers,
  type Transaction,
  writeAudit,
} from '@app/db';
import {
  type DealSide,
  mayAnswer,
  offerAfter,
  type OfferChannel,
  type OfferEvent,
  saleStateAfter,
} from '@app/domain';
import {
  and,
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
import { unionAll } from 'drizzle-orm/pg-core';

import type { LoadedAccount } from './accounts.ts';
import { lockPair, openThread, refuseIfClosed } from './contacts.ts';
import { isPartOfOffer } from './deal-views.ts';
import { loadTitle } from './deals.ts';
import { HttpError } from './errors.ts';
import { idFor } from './ids.ts';
import { isAtBooth, listing, loadListing } from './listings.ts';
import { badField } from './shows.ts';

type OfferRow = typeof offers.$inferSelect;

const REFUSALS = {
  own_item: 'Nobody can buy from a seller account that they belong to',
  coming_soon: 'This item is not for sale yet',
  on_hold: 'This item is on hold',
  show_not_on: 'This item is not at a show at the moment',
  not_sold_online: 'This item is not sold online',
  above_price: 'An offer cannot be higher than the price',
  offer_open: 'You already have an open offer for this item',
  too_many_offers: 'You have too many open offers',
  client_id_used: 'This clientId belongs to another offer',
  offer_closed: 'This offer is not open any more',
  not_your_turn: 'Only the other side can do this',
  hold_over: 'This hold has already ended',
};
const refused = (code: keyof typeof REFUSALS) => new HttpError(409, code, REFUSALS[code]);

/** The same for what does not exist and for what the caller may not know about. */
export const noSuch = (what: 'listing' | 'offer' | 'hold') =>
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

/** isNew: false when the phone had sent it before. */
export interface SentOffer {
  offerId: string;
  isNew: boolean;
}

/**
 * Makes the first offer of a negotiation. The page of the listing is asked first, so a refusal never says
 * more about an item than everyone can see there.
 */
export async function createOffer(
  tx: Transaction,
  account: LoadedAccount,
  itemId: string,
  { channel, ...terms }: Terms & { channel: OfferChannel },
): Promise<SentOffer> {
  const { amountCents } = terms;
  const shipping = shippingOf(channel, terms);
  const [seller] = await tx
    .select({ ownerId: sellerAccounts.ownerUserId })
    .from(items)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
    .where(eq(items.id, itemId));
  if (seller === undefined) throw noSuch('listing'); // word for word as for a private one, see loadListing
  await lockPair(tx, account.id, seller.ownerId, 'shared');
  const item = await lockItem(tx, itemId);
  if (item === undefined) throw noSuch('listing');
  const offerId = newId(account, terms.clientId);
  if (await isSaved(tx, offerId)) return { offerId, isNew: false };

  const { price, isOnHold, ships } = await loadListing(tx, item.id);
  await refuseTheseTwo(tx, account.id, item.sellerId);
  if (price.state === 'coming_soon') throw refused('coming_soon');
  if (isOnHold) throw refused('on_hold');
  if (channel === 'booth' && !(await isAtShowNow(tx, item.id))) throw refused('show_not_on');
  if (channel === 'online' && !ships) throw refused('not_sold_online');
  if (price.cents !== null && amountCents > price.cents) throw refused('above_price');
  const ofBuyer = and(eq(offers.buyerId, account.id), isOpen);
  if ((await tx.$count(offers, and(ofBuyer, eq(offers.itemId, item.id)))) > 0) {
    throw refused('offer_open');
  }
  // Offers for several items at the same moment can go over it by a few, and nothing depends on that.
  if ((await tx.$count(offers, ofBuyer)) >= businessConfig.openOffersPerBuyer) {
    throw refused('too_many_offers');
  }

  const itemTitle = await loadTitle(tx, item.id);
  if (itemTitle === undefined) throw new Error('A listed item has no name');
  const two = { itemId: item.id, sellerId: item.sellerId, buyerId: account.id };
  const offer = { id: offerId, ...two, itemTitle, channel, amountCents, ...shipping };
  await insertOffer(tx, account.id, { ...offer, madeBy: 'buyer' });
  await openThread(tx, { ...two, about: itemTitle });
  return { offerId, isNew: true };
}

/** Closes an offer and makes a new one with other terms and a full new time. */
export async function counterOffer(
  tx: Transaction,
  account: LoadedAccount,
  parentOfferId: string,
  terms: Terms,
): Promise<SentOffer> {
  const { amountCents } = terms;
  const { offer, item, side } = await lockOffer(tx, account, parentOfferId);
  const offerId = newId(account, terms.clientId);
  if (await isSaved(tx, offerId)) return { offerId, isNew: false };

  const { itemId, sellerId, buyerId, itemTitle, channel } = offer;
  const shipping = shippingOf(channel, terms);
  refuseAnswer(offer, side, 'countered');
  await refuseDeal(tx, offer);
  if (item.priceCents !== null && amountCents > item.priceCents) throw refused('above_price');
  await endOffers(tx, account.id, eq(offers.id, parentOfferId), { status: 'countered' });
  await insertOffer(tx, account.id, {
    id: offerId,
    parentOfferId,
    itemId,
    sellerId,
    buyerId,
    itemTitle,
    channel,
    amountCents,
    ...shipping,
    madeBy: side,
  });
  return { offerId, isNew: true };
}

/** Holds the item for the buyer (DEAL-8). Everyone else who made an offer for it is out. */
export async function acceptOffer(
  tx: Transaction,
  account: LoadedAccount,
  offerId: string,
): Promise<void> {
  const { offer, item, side } = await lockOffer(tx, account, offerId);
  if (isRepeated(offer, side, 'accepted')) return;
  refuseAnswer(offer, side, 'accepted');
  await refuseDeal(tx, offer);
  const saleState = saleStateAfter(item.saleState, 'offer_accepted');
  if (saleState === undefined) throw refused('on_hold');

  await endOffers(tx, account.id, eq(offers.id, offerId), { status: 'accepted' });
  await closeOffers(tx, account.id, eq(offers.itemId, item.id), 'other_accepted');
  const { buyerId, channel, amountCents } = offer;
  const reservationId = randomUUID();
  await tx.insert(reservations).values({
    id: reservationId,
    itemId: item.id,
    buyerId,
    offerId,
    // Online the payment decides, and not the clock (M5).
    expiresAt: channel === 'booth' ? inMinutes(windows.boothHoldMinutes) : null,
  });
  await tx.update(items).set({ saleState }).where(eq(items.id, item.id));
  await writeAudit(tx, {
    actorId: account.id,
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
  await endOffers(tx, account.id, eq(offers.id, offerId), { status });
}

/** Either side ends a hold early. Gives back the offer that it came from. */
export async function cancelHold(
  tx: Transaction,
  account: LoadedAccount,
  reservationId: string,
): Promise<string> {
  const isThis = eq(reservations.id, reservationId);
  const [found] = await tx
    .select({ itemId: offers.itemId, offerId: offers.id, buyerId: offers.buyerId })
    .from(reservations)
    .innerJoin(offers, eq(offers.id, reservations.offerId))
    .where(and(isThis, isPartOfOffer(account)));
  if (found === undefined) throw noSuch('hold');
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
async function refuseDeal(tx: Transaction, offer: OfferRow): Promise<void> {
  await refuseTheseTwo(tx, offer.buyerId, offer.sellerId);
  if (offer.channel === 'online' && !(await loadListing(tx, offer.itemId)).ships) {
    throw refused('not_sold_online'); // the seller can lose the payout check without changing the item
  }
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

const newId = (account: LoadedAccount, clientId: string | undefined) =>
  clientId === undefined ? randomUUID() : idFor(account.id, clientId);

const isSaved = async (tx: Transaction, offerId: string) =>
  (await tx.$count(offers, eq(offers.id, offerId))) > 0;

/** The caller holds the item, and has checked that the offer fits. */
async function insertOffer(
  tx: Transaction,
  actorId: string,
  offer: Omit<typeof offers.$inferInsert, 'expiresAt'> & { id: string },
): Promise<void> {
  const added = await tx
    .insert(offers)
    .values({ ...offer, expiresAt: inMinutes(OFFER_MINUTES[offer.channel]) })
    .onConflictDoNothing({ target: offers.id })
    .returning({ id: offers.id });
  // A phone that uses one id for two items at the same moment. The lock of one item does not see the other.
  if (added.length === 0) throw refused('client_id_used');
  const { id, itemTitle: _itemTitle, ...after } = offer;
  await writeAudit(tx, { actorId, action: 'offer.created', entity: 'offer', entityId: id, after });
}

/** The same as offerStatus = 'open', in a form that has an index. */
const isOpen = and(eq(offers.status, 'open'), gt(offers.expiresAt, sql`now()`));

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
): Promise<{ offerIds: string[]; waiting: number; next: string | null }> {
  const isBuyer = eq(offers.buyerId, account.id);
  const parts: { where: SQL | undefined; answers: DealSide }[] = [];
  if (as !== 'seller' && sellerId === undefined) parts.push({ where: isBuyer, answers: 'seller' });
  if (as !== 'buyer') {
    for (const membership of account.memberships) {
      if (sellerId !== undefined && membership.sellerId !== sellerId) continue;
      const isSeller = and(eq(offers.sellerId, membership.sellerId), not(isBuyer));
      parts.push({ where: isSeller, answers: 'buyer' });
    }
  }

  const isAfter = after === undefined ? undefined : comesAfter(after);
  const places: string[] = [];
  let waiting = 0;
  for (const { where, answers } of parts) {
    waiting += await db.$count(offers, and(where, isOpen, eq(offers.madeBy, answers)));
    const pending = findPending(db, where);
    const rows = await db
      .select({ place: PLACE })
      .from(offers)
      .where(
        and(
          where,
          ne(offers.status, 'countered'),
          tab === 'pending' ? inArray(offers.id, pending) : notInArray(offers.id, pending),
          isAfter,
        ),
      )
      .orderBy(desc(offers.createdAt), desc(offers.id))
      .limit(limit + 1);
    places.push(...rows.map((row) => row.place));
  }
  places.sort().reverse();
  const last = places.length > limit ? places[limit - 1] : undefined;
  return {
    offerIds: places.slice(0, limit).map((place) => place.slice(place.indexOf('|') + 1)),
    waiting,
    next: last === undefined ? null : Buffer.from(last).toString('base64url'),
  };
}

/** What still runs: open offers, and accepted ones whose hold has not ended. See isHeld for the second part. */
function findPending(db: Reader, where: SQL | undefined) {
  const holds = and(
    isNull(reservations.releasedAt),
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

/**
 * Where an offer stands in the list, as a text that sorts in the same order. With microseconds, because a
 * Date only has milliseconds.
 */
const PLACE = sql<string>`(extract(epoch from ${offers.createdAt}) * 1000000)::bigint || '|' || ${offers.id}`;
const CURSOR = /^(\d{16})\|([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

function comesAfter(cursor: string): SQL {
  const [, microseconds, id] = CURSOR.exec(Buffer.from(cursor, 'base64url').toString()) ?? [];
  if (microseconds === undefined || id === undefined) {
    throw new HttpError(400, 'invalid_request', 'The request querystring is not valid', [
      { path: '/after', issue: 'not_a_cursor' },
    ]);
  }
  return sql`(${offers.createdAt}, ${offers.id}) < (timestamptz 'epoch' + ${microseconds}::bigint * interval '1 microsecond', ${id}::uuid)`;
}

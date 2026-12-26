import { businessConfig } from '@app/config';
import {
  bids,
  isBidOpen,
  isBidShown,
  items,
  type JobSender,
  lockItem,
  offers,
  sales,
  sellerAccounts,
  sellerMembers,
  tell,
  type Transaction,
  users,
  writeAudit,
} from '@app/db';
import { saleStateAfter } from '@app/domain';
import { and, eq, inArray, sql } from 'drizzle-orm';

import type { LoadedAccount } from './accounts.ts';
import { findAddress } from './addresses.ts';
import { BIDS_FROM_LEVEL, hasUnpaid, noSuchBid } from './bids.ts';
import { buyers, hasBlocked, lockPair, openThread, owners } from './contacts.ts';
import { loadTitle } from './deals.ts';
import { noSuchItem } from './items.ts';
import { holdItem, refused } from './offers.ts';
import { beginSale } from './sales.ts';
import { fitsBid, itemRefusal } from './seller-bids.ts';

const { givenUpLimit, givenUpDays, atTableLimit } = businessConfig.bids;

/**
 * Sells an item to a bidder, and gives back the offer that it becomes. That one is accepted from the beginning,
 * and then everything is as with any other: the hold, the charge, the parcel, a dispute.
 */
export async function acceptBid(
  tx: Transaction,
  jobs: JobSender,
  account: LoadedAccount,
  bidId: string,
  itemId: string,
): Promise<string> {
  const { seller, item, bid, isOpen, isShown } = await lockBoth(tx, account, bidId, itemId);
  const isOfBoth = and(eq(offers.bidId, bidId), eq(offers.itemId, itemId));
  const [sold] = await tx.select({ id: offers.id }).from(offers).where(isOfBoth);
  if (sold !== undefined) return sold.id; // the same request again

  // Whether the bid is over comes last. Whoever cannot sell to it anyway can ask again and again, and would
  // know it before the full hour (D31).
  if (!fitsBid(item, bid)) throw refused('other_card');
  const saleState = saleStateAfter(item.saleState, 'offer_accepted');
  if (saleState === undefined) throw refused('on_hold');
  const refusal = itemRefusal(item, { isOnHold: false, ownerLevel: seller.ownerLevel }, bid);
  if (refusal !== null) throw refused(refusal);
  if ((await countGivenUp(tx, seller.id)) >= givenUpLimit) throw refused('accepting_paused');
  const { buyerId, amountCents, paymentMethodRef, expiresAt, isAnonymous } = bid;
  if (buyerId === account.id) throw refused('own_bid');
  // It is over, and everyone sees that by now. Its bidder is not looked at any more: all old bids of someone who
  // has not paid for something would change their answer together.
  if (!isOpen && !isShown) throw refused('bid_closed');
  // One answer for everything about the bidder. More would tell who they are.
  const shipTo = await findAddress(tx, buyerId);
  if (shipTo === undefined || !(await isBidderReady(tx, buyerId, isOpen, seller))) {
    throw refused('bidder_not_ready');
  }
  if (!isOpen) throw refused('bid_closed');

  const itemTitle = await loadTitle(tx, itemId);
  if (itemTitle === undefined) throw new Error('A live item has no name');
  const two = { itemId, sellerId: seller.id, buyerId };
  const [offer] = await tx
    .insert(offers)
    .values({
      ...two,
      bidId,
      itemTitle,
      madeBy: 'buyer',
      sellerUserId: account.id,
      channel: 'online',
      amountCents,
      shippingPaidBy: 'seller', // DEAL-4
      paymentMethodRef,
      status: 'accepted',
      expiresAt,
    })
    .returning();
  if (offer === undefined) throw new Error('The offer was not saved');
  await tx
    .update(bids)
    .set({ status: 'accepted', endedAt: sql`now()` })
    .where(eq(bids.id, bidId));
  await writeAudit(tx, {
    actorId: account.id,
    action: 'bid.accepted',
    entity: 'bid',
    entityId: bidId,
    before: { status: 'open' },
    after: { status: 'accepted', itemId, offerId: offer.id },
  });
  await holdItem(tx, account.id, item, offer, saleState);
  await openThread(tx, { ...two, about: itemTitle });
  const sale = { offer, soldBy: account.id, shipToId: shipTo.id, cardRef: paymentMethodRef };
  await beginSale(tx, jobs, { ...sale, isAnonymous }, account.id);
  await tell(tx, {
    kind: 'bid_accepted',
    to: 'person',
    userId: buyerId,
    groupId: bidId,
    refId: offer.id,
    by: account.id,
  });
  return offer.id;
}

/**
 * The item and the bid, as they are once nobody else can change them.
 *
 * First the two people, then the item, then the bid. Many sellers can want one bid: each holds an item of their
 * own and waits for it, and whoever has it waits for nobody.
 */
async function lockBoth(tx: Transaction, account: LoadedAccount, bidId: string, itemId: string) {
  const mine = account.memberships.map(({ sellerId }) => sellerId);
  const [seller] = await tx
    .select({ id: items.sellerId, ownerId: sellerAccounts.ownerUserId })
    .from(items)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
    .where(and(eq(items.id, itemId), inArray(items.sellerId, mine)));
  if (seller === undefined) throw noSuchItem();
  const isThis = eq(bids.id, bidId);
  const [found] = await tx.select({ buyerId: bids.buyerId }).from(bids).where(isThis);
  if (found === undefined) throw noSuchBid();
  await lockPair(tx, found.buyerId, seller.ownerId, 'shared');
  const item = await lockItem(tx, itemId);
  if (item === undefined) throw noSuchItem();
  const [locked] = await tx
    .select({
      bid: bids,
      isOpen: sql<boolean>`${isBidOpen}`,
      isShown: sql<boolean>`${isBidShown}`,
    })
    .from(bids)
    .where(isThis)
    .for('update');
  if (locked === undefined) throw noSuchBid();
  const [owner] = await tx
    .select({ status: users.status, level: users.verificationLevel })
    .from(users)
    .where(eq(users.id, seller.ownerId));
  // Someone who was suspended while we waited sells nothing any more.
  const ownerLevel = owner?.status === 'active' ? owner.level : 0;
  return { ...locked, item, seller: { ...seller, ownerLevel } };
}

/**
 * How many sales from bids this seller did not go through with. Each has shown them who had bid (Q61). It does
 * not count when the payment had failed before the seller ended it, and neither do the first ones whose bidder
 * has come to the table and paid there. The seller is not told why a payment has failed, so it makes no
 * difference whether the card was declined or the bank wants to ask the bidder.
 */
async function countGivenUp(tx: Transaction, sellerId: string): Promise<number> {
  const isAtTable = sql`exists (select from app.sales booth where booth.item_id = sales.item_id
    and booth.offer_id = sales.offer_id and booth.channel = 'booth')`;
  // Each of these reasons has the name of the change that has ended the sale.
  const wasUnpaid = sql`exists (select from app.audit_log change where change.entity = 'sale'
    and change.entity_id = sales.id and change.after ->> 'change' = sales.ended_because
    and change.before ->> 'paymentState' = 'failed')`;
  const [found] = await tx
    .select({
      atTable: sql<number>`(count(*) filter (where ${isAtTable}))::int`,
      others: sql<number>`(count(*) filter (where not ${isAtTable}))::int`,
    })
    .from(sales)
    .where(
      and(
        eq(sales.sellerId, sellerId),
        inArray(sales.endedBecause, ['cancelled_by_seller', 'sold_at_booth', 'not_shipped']),
        sql`${sales.createdAt} > now() - make_interval(days => ${givenUpDays})`,
        sql`exists (select from app.offers where offers.id = sales.offer_id and offers.bid_id is not null)`,
        sql`not ${wasUnpaid}`,
      ),
    );
  const { atTable, others } = found ?? { atTable: 0, others: 0 };
  return others + Math.max(0, atTable - atTableLimit);
}

/**
 * Whether the bidder can still buy from this seller. The caller holds the pair. A block by the seller does not
 * count: they could block one person after the other, and see at which one the answer changes (D31).
 */
async function isBidderReady(
  tx: Transaction,
  buyerId: string,
  isOpen: boolean,
  seller: { id: string; ownerId: string },
): Promise<boolean> {
  const worksHere = and(eq(sellerMembers.sellerId, seller.id), eq(sellerMembers.userId, buyerId));
  const [bidder] = await tx
    .select({
      status: buyers.status,
      level: buyers.verificationLevel,
      hasBlockedThem: hasBlocked(buyers.id, owners.id),
    })
    .from(buyers)
    .innerJoin(owners, eq(owners.id, seller.ownerId))
    .where(eq(buyers.id, buyerId));
  return (
    bidder !== undefined &&
    // A suspension has ended the bid, and then the answer is that it is over.
    (bidder.status === 'active' || !isOpen) &&
    bidder.level >= BIDS_FROM_LEVEL &&
    !bidder.hasBlockedThem &&
    (await tx.$count(sellerMembers, worksHere)) === 0 &&
    !(await hasUnpaid(tx, buyerId))
  );
}

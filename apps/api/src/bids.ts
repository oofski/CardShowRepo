import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import {
  bids,
  cards,
  type Database,
  endBids,
  isBidOpen,
  isHeld,
  items,
  sales,
  sealedProducts,
  sellerAccounts,
  type Transaction,
  USER_LOCK,
  users,
  writeAudit,
} from '@app/db';
import { cleanGrade, type Grader } from '@app/domain';
import type { PaymentProvider } from '@app/providers';
import { and, eq, gte, inArray, lte, ne, not, notInArray, or, type SQL, sql } from 'drizzle-orm';

import type { LoadedAccount } from './accounts.ts';
import { findAddress } from './addresses.ts';
import { againIfJoined, describeBox, describeCard, isCard } from './catalog.ts';
import { buyers, isClosed, owners } from './contacts.ts';
import { badField, HttpError } from './errors.ts';
import { idFor } from './ids.ts';
import { SHIPS_FROM_LEVEL } from './listings.ts';
import { hasCard, refuseCharge, refused } from './offers.ts';
import { isPublic, isPublicBox } from './public-cards.ts';

type Reader = Pick<Database, 'select' | '$count'>;
const RULES = businessConfig.bids;

/** From this level on someone can bid, and a seller can accept it (TRUST-2). */
export const BIDS_FROM_LEVEL = 1;

export const noSuchBid = () => new HttpError(404, 'not_found', 'There is no such bid');
const noSuch = (what: 'card' | 'box') =>
  new HttpError(404, 'not_found', `There is no such ${what}`);

const fullTime = sql<Date>`now() + make_interval(mins => ${businessConfig.windows.bidMinutes})`;

/** One exact grade of a card, or a box. */
type Target =
  | { cardId: string; sealedProductId: null; grader: Grader; grade: string }
  | { cardId: null; sealedProductId: string; grader: null; grade: null };

/** The rows that are for exactly this. */
const isFor = (table: typeof bids | typeof items, target: Target): SQL | undefined =>
  target.cardId === null
    ? eq(table.sealedProductId, target.sealedProductId)
    : and(
        eq(table.cardId, target.cardId),
        eq(table.grader, target.grader),
        eq(table.grade, target.grade),
      );

export interface BidInput {
  clientId?: string | undefined;
  /** Their open bid for the same thing, whose place this one takes. */
  replacesBidId?: string | undefined;
  cardId?: string | undefined;
  sealedProductId?: string | undefined;
  slab?: { grader: Grader; grade: string } | undefined;
  amountCents: number;
  isAnonymous: boolean;
  paymentMethodId: string;
}

const newId = (account: LoadedAccount, clientId: string | undefined) =>
  clientId === undefined ? randomUUID() : idFor(`${account.id}:bid`, clientId);
const isSaved = async (db: Pick<Database, '$count'>, bidId: string) =>
  (await db.$count(bids, eq(bids.id, bidId))) > 0;

/** Before the transaction, because nothing asks the provider inside of one. */
export async function checkBidCard(
  db: Reader,
  payments: PaymentProvider,
  account: LoadedAccount,
  { clientId, paymentMethodId }: BidInput,
): Promise<void> {
  // A phone that sends its bid again gets it back, although the card can be gone since.
  if (await isSaved(db, newId(account, clientId))) return;
  if (!(await hasCard(payments, account, paymentMethodId))) {
    throw badField('/paymentMethodId', 'unknown');
  }
}

/**
 * Makes a bid, or changes one. A change names the bid whose place it takes: when a seller has accepted that one
 * a moment ago it is refused, so nobody who wanted one card buys two.
 *
 * Locks: the bidder, so that the limits hold, then the card or box, then their old bid.
 */
export async function placeBid(
  tx: Transaction,
  account: LoadedAccount,
  input: BidInput,
): Promise<{ bidId: string; isNew: boolean }> {
  const { amountCents, isAnonymous, paymentMethodId, replacesBidId } = input;
  await lockBidder(tx, account.id);
  const bidId = newId(account, input.clientId);
  if (await isSaved(tx, bidId)) return { bidId, isNew: false };
  const { title, ...target } = await lockTarget(tx, input);
  await refuseBidder(tx, account, target, amountCents);

  const isMine = eq(bids.buyerId, account.id);
  const isForThis = and(isMine, isFor(bids, target));
  // The tables allow one open bid for each thing, and one whose time is up still says open.
  const isOver = and(isForThis, lte(bids.expiresAt, sql`now()`));
  await endBids(tx, null, isOver, { status: 'expired', endedBecause: 'time' });

  const isOther = replacesBidId === undefined ? undefined : ne(bids.id, replacesBidId);
  const isMixed = and(isMine, isBidOpen, isOther, ne(bids.isAnonymous, isAnonymous));
  if (!RULES.mixedNames && (await tx.$count(bids, isMixed)) > 0) throw refused('mixed_names');
  if (replacesBidId !== undefined) {
    const isOld = and(isForThis, eq(bids.id, replacesBidId));
    if (await renewOrEnd(tx, account.id, isOld, input)) {
      return { bidId: replacesBidId, isNew: false };
    }
  } else if ((await tx.$count(bids, and(isForThis, isBidOpen))) > 0) throw refused('bid_open');
  await refuseTooMany(tx, and(isMine, isBidOpen), amountCents);

  const terms = { ...target, amountCents, isAnonymous };
  await tx.insert(bids).values({
    id: bidId,
    buyerId: account.id,
    ...terms,
    title,
    paymentMethodRef: paymentMethodId,
    expiresAt: fullTime,
  });
  await writeAudit(tx, {
    actorId: account.id,
    action: 'bid.created',
    entity: 'bid',
    entityId: bidId,
    after: terms,
  });
  return { bidId, isNew: true };
}

/**
 * Someone can be suspended after their request was let in. That takes the same lock, and then ends all bids. So
 * either it finds this bid, or we find the suspension here.
 */
async function lockBidder(tx: Transaction, userId: string): Promise<void> {
  const [user] = await tx
    .select({ status: users.status, level: users.verificationLevel })
    .from(users)
    .where(eq(users.id, userId))
    .for(USER_LOCK);
  if (user?.status !== 'active') {
    throw new HttpError(403, 'account_suspended', 'This account is suspended');
  }
  if (user.level < BIDS_FROM_LEVEL) {
    throw new HttpError(403, 'verification_required', 'Bids need a higher verification level');
  }
}

/** What someone bids on. Until the bid is saved, nobody can correct or delete it. */
async function lockTarget(
  tx: Transaction,
  { cardId, sealedProductId, slab }: BidInput,
): Promise<Target & { title: string }> {
  if (cardId !== undefined && sealedProductId !== undefined) {
    throw badField('/sealedProductId', 'more_than_one_product');
  }
  if (cardId !== undefined) {
    if (slab === undefined) throw badField('/slab', 'required');
    const { grader } = slab;
    const grade = cleanGrade(grader, slab.grade);
    if (grade === undefined) throw badField('/slab/grade', 'not_a_grade');
    const isThis = and(isCard(cardId), isPublic(tx));
    const find = async () => {
      const [found] = await tx.select().from(cards).where(isThis).for('key share');
      return found;
    };
    const card = await againIfJoined(find);
    if (card === undefined) throw noSuch('card');
    const title = `${describeCard(card)} ${grader} ${grade}`;
    return { cardId: card.id, sealedProductId: null, grader, grade, title };
  }
  if (sealedProductId === undefined) throw badField('/cardId', 'required');
  if (slab !== undefined) throw badField('/slab', 'not_for_a_box');
  const isThis = and(eq(sealedProducts.id, sealedProductId), isPublicBox(tx));
  const [box] = await tx.select().from(sealedProducts).where(isThis).for('key share');
  if (box === undefined) throw noSuch('box');
  // Without one, each seller has a row of their own for the same box.
  if (box.upc === null) throw refused('no_barcode');
  return { cardId: null, sealedProductId, grader: null, grade: null, title: describeBox(box) };
}

const isListed = sql`app.is_listed(${items.visibility}, ${items.saleState})`;

/** What keeps this person from bidding this much for it, whatever they have bid before. */
async function refuseBidder(
  tx: Transaction,
  account: LoadedAccount,
  target: Target,
  amountCents: number,
): Promise<void> {
  // They would push up their own price.
  const mine = account.memberships.map(({ sellerId }) => sellerId);
  const isOwn = and(inArray(items.sellerId, mine), isFor(items, target), isListed);
  if (!RULES.onOwnListings && (await tx.$count(items, isOwn)) > 0) throw refused('own_item');
  if ((await findAddress(tx, account.id)) === undefined) throw refused('address_required');
  refuseCharge(amountCents);
  if (await hasUnpaid(tx, account.id)) throw refused('pay_first');
  const isUnpaid = and(
    eq(sales.buyerId, account.id),
    or(
      inArray(sales.endedBecause, ['payment_failed', 'cancelled_by_buyer']),
      // Also when the seller did not wait for them. But not when the bank only wants to ask them: a seller could
      // end the sale at once, and an honest bidder would be stopped.
      and(
        inArray(sales.endedBecause, ['cancelled_by_seller', 'sold_at_booth']),
        endedAfter('paymentProblem', 'declined'),
        not(isPaidAtTable),
        // They have paid in the end, and the seller was faster. The money goes back.
        notInArray(sales.paymentState, ['refund_pending', 'refunded']),
      ),
    ),
    sql`${sales.createdAt} > now() - make_interval(days => ${RULES.unpaidDays})`,
  );
  if ((await tx.$count(sales, isUnpaid)) >= RULES.unpaidLimit) throw refused('bids_paused');
  const itemId = await findCheaper(tx, account.id, target, amountCents);
  if (itemId !== undefined) {
    const { message } = refused('listed_for_less');
    throw new HttpError(409, 'listed_for_less', message, [{ path: '/itemId', issue: itemId }]);
  }
}

/** Whether the buyer of an online sale has come to the table and paid there, for a query with sales. */
export const isPaidAtTable = sql`exists (select from app.sales booth where booth.item_id = sales.item_id
  and booth.offer_id = sales.offer_id and booth.channel = 'booth')`;

/**
 * What a sale was before the change that has ended it, for a query with sales. Only for the reasons that have the
 * name of that change.
 */
export const endedAfter = (key: 'paymentState' | 'paymentProblem', value: string) =>
  sql`exists (select from app.audit_log change where change.entity = 'sale'
    and change.entity_id = sales.id and change.after ->> 'change' = sales.ended_because
    and change.before ->> ${key} = ${value})`;

/** Whether they still have to pay for something that they have bought. */
export const hasUnpaid = async (db: Reader, buyerId: string) =>
  (await db.$count(sales, and(eq(sales.buyerId, buyerId), eq(sales.paymentState, 'failed')))) > 0;

/** The cheapest copy that they could buy now for this much or less. Its page says all of this to everyone. */
async function findCheaper(
  tx: Transaction,
  buyerId: string,
  target: Target,
  amountCents: number,
): Promise<string | undefined> {
  const [found] = await tx
    .select({ id: items.id })
    .from(items)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
    .innerJoin(owners, eq(owners.id, sellerAccounts.ownerUserId))
    .innerJoin(buyers, eq(buyers.id, buyerId))
    .where(
      and(
        isFor(items, target),
        isListed,
        eq(items.visibility, 'live'),
        items.ships,
        not(isHeld),
        lte(items.priceCents, amountCents),
        gte(owners.verificationLevel, SHIPS_FROM_LEVEL),
        not(isClosed),
      ),
    )
    .orderBy(items.priceCents, items.id)
    .limit(1);
  return found?.id;
}

/**
 * true = the terms are the same, so the old bid stays, with a full new time and this card. Others cannot see
 * that, or they would know which bids are renewed together. false = it is over, and a new one takes its place.
 */
async function renewOrEnd(
  tx: Transaction,
  userId: string,
  isOld: SQL | undefined,
  { amountCents, isAnonymous, paymentMethodId }: BidInput,
): Promise<boolean> {
  const [old] = await tx
    .select({ bid: bids, isOpen: sql<boolean>`${isBidOpen}` })
    .from(bids)
    .where(isOld)
    .for('update');
  if (old === undefined) throw noSuchBid();
  if (!old.isOpen) throw refused('bid_closed');
  const isThis = eq(bids.id, old.bid.id);
  if (old.bid.amountCents === amountCents && old.bid.isAnonymous === isAnonymous) {
    const renewed = { paymentMethodRef: paymentMethodId, expiresAt: fullTime };
    await tx.update(bids).set(renewed).where(isThis);
    return true;
  }
  await endBids(tx, userId, isThis, { status: 'withdrawn', endedBecause: 'replaced' });
  return false;
}

async function refuseTooMany(tx: Transaction, isOpen: SQL | undefined, amountCents: number) {
  const [open] = await tx
    .select({
      count: sql<number>`count(*)::int`,
      cents: sql<number>`coalesce(sum(${bids.amountCents}), 0)::int`,
    })
    .from(bids)
    .where(isOpen);
  const { count, cents } = open ?? { count: 0, cents: 0 };
  if (count >= RULES.openPerBuyer) throw refused('too_many_bids');
  if (cents + amountCents > RULES.openCentsPerBuyer) throw refused('bids_too_high');
}

export async function withdrawBid(
  tx: Transaction,
  account: LoadedAccount,
  bidId: string,
): Promise<void> {
  const [found] = await tx
    .select({ endedBecause: bids.endedBecause, isOpen: sql<boolean>`${isBidOpen}` })
    .from(bids)
    .where(and(eq(bids.id, bidId), eq(bids.buyerId, account.id)))
    .for('update');
  if (found === undefined) throw noSuchBid();
  // Not when another one has taken its place: that one is still open.
  if (found.endedBecause === 'by_bidder') return;
  if (!found.isOpen) throw refused('bid_closed');
  const end = { status: 'withdrawn', endedBecause: 'by_bidder' } as const;
  await endBids(tx, account.id, eq(bids.id, bidId), end);
}

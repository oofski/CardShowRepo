import {
  bids,
  cards,
  type Database,
  isBidPublic,
  isHeld,
  items,
  sealedProducts,
  sellerAccounts,
  users,
} from '@app/db';
import { and, asc, desc, eq, inArray, ne, or, type SQL, sql } from 'drizzle-orm';

import type { LoadedAccount, Membership } from './accounts.ts';
import { describeBox, describeCard } from './catalog.ts';
import { buyers } from './contacts.ts';
import { feesFor } from './deal-views.ts';
import { badQuery } from './errors.ts';
import type { ItemRow } from './items.ts';
import { SHIPS_FROM_LEVEL } from './listings.ts';
import type { Page } from './pages.ts';
import { viewBidder } from './public-bids.ts';
import { slabOf } from './slabs.ts';

type Reader = Pick<Database, 'select'>;
type BidRow = typeof bids.$inferSelect;

type Product = Pick<ItemRow, 'cardId' | 'sealedProductId' | 'grader' | 'grade'>;
/** Whether an item is exactly what a bid is for. */
export const fitsBid = (item: Product, bid: Product): boolean =>
  item.cardId === bid.cardId &&
  item.sealedProductId === bid.sealedProductId &&
  item.grader === bid.grader &&
  item.grade === bid.grade;

/** What keeps a seller from selling an item to a bid that it fits. They can see all of it. */
export const ITEM_REFUSALS = ['removed', 'on_hold', 'not_sold_online', 'above_price'] as const;

export function itemRefusal(
  item: Pick<ItemRow, 'removedAt' | 'visibility' | 'ships' | 'priceCents'>,
  { isOnHold, ownerLevel }: { isOnHold: boolean; ownerLevel: number },
  { amountCents }: BidRow,
): (typeof ITEM_REFUSALS)[number] | null {
  if (item.removedAt !== null) return 'removed'; // first, because no other advice helps
  if (isOnHold) return 'on_hold';
  const isSoldOnline = item.visibility === 'live' && item.ships && ownerLevel >= SHIPS_FROM_LEVEL;
  if (!isSoldOnline) return 'not_sold_online';
  // Nobody pays more than the page of the item says.
  return item.priceCents !== null && item.priceCents < amountCents ? 'above_price' : null;
}

/** For one bid. A dealer can have hundreds of copies of a box. */
const ITEMS_SHOWN = 10;
/** The amount and the id of the last bid. A time would tell which bids are new. */
const CURSOR = /^(\d{1,9})_([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/**
 * The bids for what a seller has and has not sold, the highest first. They are the bids of the public page, also
 * those of people whom they have blocked and of their own staff: one that is missing here would tell who made it.
 */
export async function listBidsForSeller(
  db: Reader,
  account: LoadedAccount,
  { sellerId, role, plan }: Membership,
  { itemId, after, limit }: Page & { itemId?: string | undefined },
) {
  const [, lastAmount, lastId] = CURSOR.exec(after ?? '') ?? [];
  if (after !== undefined && lastId === undefined) throw badQuery('/after', 'not_a_cursor');
  const isStock = and(
    eq(items.sellerId, sellerId),
    inArray(items.saleState, ['available', 'reserved']),
    itemId === undefined ? undefined : eq(items.id, itemId),
  );
  const isForStock = or(
    sql`(${bids.cardId}, ${bids.grader}, ${bids.grade}) in
      (select ${items.cardId}, ${items.grader}, ${items.grade} from ${items} where ${isStock})`,
    sql`${bids.sealedProductId} in (select ${items.sealedProductId} from ${items} where ${isStock})`,
  );
  const isShown = and(isForStock, isBidPublic(buyers.status), ne(bids.buyerId, account.id));
  const [all] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(bids)
    .innerJoin(buyers, eq(buyers.id, bids.buyerId))
    .where(isShown);
  const isNext =
    lastId === undefined
      ? undefined
      : sql`(${bids.amountCents}, ${bids.id}) < (${lastAmount}::int, ${lastId}::uuid)`;
  const found = await db
    .select({
      bid: bids,
      bidder: { handle: buyers.handle, displayName: buyers.displayName },
      card: cards,
      box: sealedProducts,
    })
    .from(bids)
    .innerJoin(buyers, eq(buyers.id, bids.buyerId))
    .leftJoin(cards, eq(cards.id, bids.cardId))
    .leftJoin(sealedProducts, eq(sealedProducts.id, bids.sealedProductId))
    .where(and(isShown, isNext))
    .orderBy(desc(bids.amountCents), desc(bids.id))
    .limit(limit + 1);
  const page = found.slice(0, limit);
  const last = found.length > limit ? page.at(-1)?.bid : undefined;
  const findItems = await loadStock(
    db,
    isStock,
    page.map(({ bid }) => bid),
  );
  return {
    bids: page.map(({ bid, bidder, card, box }) => {
      const { amountCents } = bid;
      const fees = feesFor(plan, { priceCents: amountCents, shippingCents: 0 });
      // As it is called now. The title of a bid is that of its day, and could tell which ones are older.
      const title = box === null ? card && describeCard(card) : describeBox(box);
      return {
        id: bid.id,
        cardId: bid.cardId,
        sealedProductId: bid.sealedProductId,
        slab: slabOf(bid),
        title: [title, bid.grader, bid.grade].filter((part) => part !== null).join(' '),
        amountCents,
        currency: bid.currency,
        bidder: viewBidder(bid.isAnonymous, bidder),
        youGetCents:
          role === 'owner' ? amountCents - fees.processingCents - fees.appFeeCents : null,
        items: findItems(bid),
      };
    }),
    total: all?.total ?? 0,
    next: last === undefined ? null : `${last.amountCents}_${last.id}`,
  };
}

/** What a seller has for each of these bids: first what can be sold now, then the oldest. */
async function loadStock(db: Reader, isStock: SQL | undefined, wanted: readonly BidRow[]) {
  const cardIds = wanted.flatMap(({ cardId }) => cardId ?? []);
  const boxIds = wanted.flatMap(({ sealedProductId }) => sealedProductId ?? []);
  const isWanted = or(inArray(items.cardId, cardIds), inArray(items.sealedProductId, boxIds));
  const stock = await db
    .select({ item: items, isOnHold: isHeld, ownerLevel: users.verificationLevel })
    .from(items)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .where(and(isStock, isWanted))
    .orderBy(asc(items.createdAt), asc(items.id));
  return (bid: BidRow) =>
    stock
      .filter(({ item }) => fitsBid(item, bid))
      .map(({ item, ...facts }) => ({
        id: item.id,
        serial: item.serial,
        certNumber: item.certNumber,
        visibility: item.visibility,
        priceCents: item.priceCents,
        refusal: itemRefusal(item, facts, bid),
      }))
      .toSorted((a, b) => Number(a.refusal !== null) - Number(b.refusal !== null))
      .slice(0, ITEMS_SHOWN);
}

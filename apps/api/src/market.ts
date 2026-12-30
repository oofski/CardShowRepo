import {
  bids,
  bidsShownAt,
  type Database,
  isBidPublic,
  isHeld,
  items,
  publicSales,
  sellerAccounts,
  users,
} from '@app/db';
import { compareSlabs, type Slab } from '@app/domain';
import { and, eq, sql, type SQLWrapper } from 'drizzle-orm';

import { summarizeSales } from './comps.ts';
import { buyers } from './contacts.ts';
import { listing } from './listings.ts';
import { loadPublicBids } from './public-bids.ts';
import { slabOf } from './slabs.ts';

type Reader = Pick<Database, 'select' | 'execute'>;
type Product = { cardId: string } | { sealedProductId: string };

/** Every copy that a page counts, as many as the search finds. */
export const copiesInMarket = (db: Pick<Database, 'select'>) =>
  db
    .select({
      itemId: items.id,
      cardId: items.cardId,
      sealedProductId: items.sealedProductId,
      grader: items.grader,
      grade: items.grade,
      // This table has no price for a teaser.
      priceCents: listing.priceCents,
      isHeld: isHeld.as('is_held'),
    })
    .from(items)
    .innerJoin(listing, eq(listing.itemId, items.id))
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    // Of the real item too, so that a mistake in a trigger could not show a private one.
    .where(
      and(eq(users.status, 'active'), sql`app.is_listed(${items.visibility}, ${items.saleState})`),
    )
    .as('copy');

/**
 * What is asked, bid and paid for one card or box, by grade. The three parts can be a moment apart, which is
 * normal for a page. Nothing here depends on who asks, or on who is behind something anonymous.
 */
export async function loadMarket(db: Reader, product: Product) {
  const isSale =
    'cardId' in product
      ? eq(publicSales.cardId, product.cardId)
      : eq(publicSales.sealedProductId, product.sealedProductId);
  // Before the bids, so that the page never says that they are newer than they are.
  const shownAt = await loadShownAt(db);
  const asks = await loadAsks(db, product);
  const publicBids = await loadPublicBids(db, product);
  const sales = await summarizeSales(db, isSale);

  const slabs = new Map(
    [...asks, ...publicBids, ...sales].map(({ slab }) => [nameOf(slab), slab] as const),
  );
  const grades = [...slabs.values()].toSorted(compareSlabs).map((slab) => {
    const isThis = (group: { slab: Slab | null }) => nameOf(group.slab) === nameOf(slab);
    return {
      slab,
      asks: asks.find(isThis) ?? { count: 0, lowestCents: null },
      bids: publicBids.find(isThis) ?? { count: 0, highest: [] },
      sales: sales.find(isThis) ?? { count: 0, lastCents: null, lastSoldOn: null, typical: null },
    };
  });
  return { currency: 'USD' as const, bidsShownAt: shownAt, grades };
}

const nameOf = (slab: Slab | null) => (slab === null ? '' : `${slab.grader} ${slab.grade}`);

async function loadShownAt(db: Reader): Promise<Date> {
  const [row] = await db
    .select({ at: sql<Date>`${bidsShownAt}`.mapWith(bids.createdAt) })
    .from(sql`(values (1)) as one`);
  if (row === undefined) throw new Error('Postgres does not know the time');
  return row.at;
}

/** The price is what someone can buy it for now. */
async function loadAsks(db: Reader, product: Product) {
  const copy = copiesInMarket(db);
  const rows = await db
    .select({
      grader: copy.grader,
      grade: copy.grade,
      count: sql<number>`count(*)::int`,
      lowestCents: sql<number | null>`min(${copy.priceCents}) filter (where not ${copy.isHeld})`,
    })
    .from(copy)
    .where(
      'cardId' in product
        ? eq(copy.cardId, product.cardId)
        : eq(copy.sealedProductId, product.sealedProductId),
    )
    .groupBy(copy.grader, copy.grade);
  return rows.map(({ count, lowestCents, ...one }) => ({
    slab: slabOf(one),
    count,
    lowestCents,
  }));
}

/** A card in one grade, where null is one without a slab, or a box. */
export type Copies = { cardId: string; slab: Slab | null } | { sealedProductId: string };

export interface Offered {
  /** That somebody can buy now: with a price, and not on hold. */
  copies: number;
  lowestCents: number | null;
  /** The copy with that price. */
  cheapestId: string | null;
  highestBidCents: number | null;
}

const copiesName = (one: Copies) =>
  'cardId' in one ? `${one.cardId} ${nameOf(one.slab)}` : one.sealedProductId;

/**
 * What somebody can buy of each of these now, and what is bid for it, for a list. All in one query, by the rules of
 * loadMarket(), and like that the same for everybody.
 */
export async function loadOffered(
  db: Pick<Database, 'select' | 'execute'>,
  wanted: readonly Copies[],
): Promise<(one: Copies) => Offered> {
  const all = new Map(wanted.map((one) => [copiesName(one), one]));
  const column = (read: (one: Copies) => string | null | undefined) =>
    sql.param([...all.values()].map((one) => read(one) ?? null));
  const slabIn = (one: Copies) => ('cardId' in one ? one.slab : null);
  const copy = copiesInMarket(db);
  const isIt = (
    cardId: SQLWrapper,
    boxId: SQLWrapper,
    grader: SQLWrapper,
    grade: SQLWrapper,
  ) => sql`(
    (${cardId} = asked.card_id and (${grader}, ${grade}) is not distinct from (asked.grader, asked.grade))
    or ${boxId} = asked.box_id)`;
  const { rows } =
    all.size === 0
      ? { rows: [] }
      : await db.execute<{
          name: string;
          copies: number;
          lowest_cents: number | null;
          cheapest_id: string | null;
          highest_bid_cents: number | null;
        }>(sql`
    with asked as (
      select * from unnest(${sql.param([...all.keys()])}::text[],
        ${column((one) => ('cardId' in one ? one.cardId : null))}::uuid[],
        ${column((one) => ('cardId' in one ? null : one.sealedProductId))}::uuid[],
        ${column((one) => slabIn(one)?.grader)}::text[], ${column((one) => slabIn(one)?.grade)}::text[]
      ) as asked (name, card_id, box_id, grader, grade)
    ), offered as (
      select asked.name, count(*)::int as copies, min(${copy.priceCents}) as lowest_cents,
        (array_agg(${copy.itemId} order by ${copy.priceCents}, ${copy.itemId}))[1] as cheapest_id
      from asked join ${copy} on ${isIt(copy.cardId, copy.sealedProductId, copy.grader, copy.grade)}
      where ${copy.priceCents} is not null and not ${copy.isHeld}
      group by asked.name
    ), bid as (
      select asked.name, max(${bids.amountCents}) as highest_bid_cents
      from asked join ${bids} on ${isIt(bids.cardId, bids.sealedProductId, bids.grader, bids.grade)}
      join ${users} ${buyers} on ${buyers.id} = ${bids.buyerId}
      where ${isBidPublic(buyers.status)}
      group by asked.name
    )
    select name, coalesce(copies, 0) as copies, lowest_cents, cheapest_id, highest_bid_cents
    from asked left join offered using (name) left join bid using (name)`);
  const found = new Map(rows.map((row) => [row.name, row]));
  return (one) => {
    const row = found.get(copiesName(one));
    return {
      copies: row?.copies ?? 0,
      lowestCents: row?.lowest_cents ?? null,
      cheapestId: row?.cheapest_id ?? null,
      highestBidCents: row?.highest_bid_cents ?? null,
    };
  };
}

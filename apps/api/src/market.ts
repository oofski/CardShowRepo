import {
  bids,
  bidsShownAt,
  type Database,
  isHeld,
  items,
  publicSales,
  sealedProducts,
  sellerAccounts,
  users,
} from '@app/db';
import { compareSlabs, type Slab } from '@app/domain';
import { and, eq, exists, isNull, ne, or, type SQL, sql } from 'drizzle-orm';

import { FROM_SELLER } from './catalog.ts';
import { summarizeSales } from './comps.ts';
import { listing } from './listings.ts';
import { loadPublicBids } from './public-bids.ts';
import { slabOf } from './slabs.ts';

type Reader = Pick<Database, 'select' | 'execute'>;

/** The same rule as for a card: what a seller typed in shows only while an item with it is published. */
export async function findPublicBox(db: Reader, boxId: string) {
  const isPublished = db
    .select({ one: sql`1` })
    .from(items)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    .where(
      and(
        eq(items.sealedProductId, sealedProducts.id),
        ne(items.visibility, 'private'),
        eq(users.status, 'active'),
      ),
    );
  const [box] = await db
    .select()
    .from(sealedProducts)
    .where(
      and(
        eq(sealedProducts.id, boxId),
        isNull(sealedProducts.sellerId),
        or(ne(sealedProducts.source, FROM_SELLER), exists(isPublished)),
      ),
    );
  return box;
}

/**
 * What is asked, bid and paid for one card or box, by grade. The three parts can be a moment apart, which is
 * normal for a page. Nothing here depends on who asks, or on who is behind something anonymous.
 */
export async function loadMarket(
  db: Reader,
  product: { cardId: string } | { sealedProductId: string },
) {
  const [isAsk, isSale] =
    'cardId' in product
      ? [eq(items.cardId, product.cardId), eq(publicSales.cardId, product.cardId)]
      : [
          eq(items.sealedProductId, product.sealedProductId),
          eq(publicSales.sealedProductId, product.sealedProductId),
        ];
  // Before the bids, so that the page never says that they are newer than they are.
  const shownAt = await loadShownAt(db);
  const asks = await loadAsks(db, isAsk);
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

/** As many as the search finds. The price is what someone can buy it for now. */
async function loadAsks(db: Reader, isIt: SQL) {
  const rows = await db
    .select({
      grader: items.grader,
      grade: items.grade,
      count: sql<number>`count(*)::int`,
      // This table has no price for a teaser.
      lowestCents: sql<number | null>`min(${listing.priceCents}) filter (where not ${isHeld})`,
    })
    .from(items)
    .innerJoin(listing, eq(listing.itemId, items.id))
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
    .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
    // Of the real item too, so that a mistake in a trigger could not show a private one.
    .where(
      and(
        isIt,
        eq(users.status, 'active'),
        sql`app.is_listed(${items.visibility}, ${items.saleState})`,
      ),
    )
    .groupBy(items.grader, items.grade);
  return rows.map(({ count, lowestCents, ...copy }) => ({
    slab: slabOf(copy),
    count,
    lowestCents,
  }));
}

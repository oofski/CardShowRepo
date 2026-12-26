import { cards, type Database, publicSales, sealedProducts } from '@app/db';
import { desc, eq, sql } from 'drizzle-orm';

import { cutSales, soldOn } from './comps.ts';
import type { Page } from './pages.ts';
import { slabOf } from './slabs.ts';

/**
 * What was sold online, the last completed one first (DEAL-3). All in one query, so that a page is right for one
 * moment. The view has no buyer of an anonymous sale. Never add who sold it, or anything of the copy but its
 * grade: a serial number, a photo or a time leads to the listing.
 */
export async function loadFeed(db: Pick<Database, 'select'>, { after, limit }: Page) {
  const { completedAt, id } = publicSales;
  // A mark that is not public any more gives an empty page. Its place would tell when it was completed.
  const last = sql`(select ${completedAt}, ${id} from ${publicSales} where ${id} = ${after})`;
  const rows = await db
    .select({
      id,
      card: cards,
      sealedProduct: sealedProducts,
      grader: publicSales.grader,
      grade: publicSales.grade,
      totalCents: publicSales.totalCents,
      currency: publicSales.currency,
      soldOn,
      handle: publicSales.buyerHandle,
      displayName: publicSales.buyerName,
    })
    .from(publicSales)
    .leftJoin(cards, eq(cards.id, publicSales.cardId))
    .leftJoin(sealedProducts, eq(sealedProducts.id, publicSales.sealedProductId))
    .where(after === undefined ? undefined : sql`(${completedAt}, ${id}) < ${last}`)
    .orderBy(desc(completedAt), desc(id))
    .limit(limit + 1);
  const { page, next } = cutSales(rows, limit);
  return {
    sales: page.map(({ id: _id, handle, displayName, grader, grade, ...sale }) => ({
      ...sale,
      slab: slabOf({ grader, grade }),
      buyer: handle === null || displayName === null ? null : { handle, displayName },
    })),
    next,
  };
}

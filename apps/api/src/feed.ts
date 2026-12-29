import { businessConfig } from '@app/config';
import { cards, type Database, publicSales, sealedProducts } from '@app/db';
import { and, desc, eq, sql } from 'drizzle-orm';

import { cutSales, firstDayOf, isWithin, soldOn } from './comps.ts';
import type { Page } from './pages.ts';
import { slabOf } from './slabs.ts';

/**
 * What was paid the time before for the same card in the same grade, or for the same box, for the sales in `page`. By the
 * time of the payment, as the list of comps has it, and not by the order of the feed. A card without a slab has none.
 * It goes through the sales of each card once: one after the other, a page full of one popular card would take seconds.
 */
const earlier = sql`(
  select sale.id, sale.cents
  from (select distinct card_id, sealed_product_id, grader, grade from page) one
  cross join lateral (
    select id, lag(total_cents) over (order by sold_at, id) as cents from ${publicSales}
    where (card_id = one.card_id and grader = one.grader and grade = one.grade)
      or sealed_product_id = one.sealed_product_id
  ) sale
) earlier`;

/**
 * What was sold online, the last completed one first (DEAL-3). All sales in one query, so that a page is right for one
 * moment. The view has no buyer of an anonymous sale. Never add who sold it, or anything of the copy but its
 * grade: a serial number, a photo or a time leads to the listing.
 */
export async function loadFeed(
  db: Pick<Database, 'select' | 'with' | '$with'>,
  { after, limit }: Page,
  bar = businessConfig.feed.bar,
) {
  const { completedAt, id, cardId, sealedProductId } = publicSales;
  const copy = { grader: publicSales.grader, grade: publicSales.grade };
  const newestFirst = [desc(completedAt), desc(id)];
  // A mark that is not public any more gives an empty page. Its place would tell when it was completed.
  const last = sql`(select ${completedAt}, ${id} from ${publicSales} where ${id} = ${after})`;
  const chosen = db.$with('page').as(
    db
      .select({ id, cardId, sealedProductId, ...copy })
      .from(publicSales)
      .where(after === undefined ? undefined : sql`(${completedAt}, ${id}) < ${last}`)
      .orderBy(...newestFirst)
      .limit(limit + 1),
  );
  const rows = await db
    .with(chosen)
    .select({
      id,
      card: cards,
      sealedProduct: sealedProducts,
      ...copy,
      totalCents: publicSales.totalCents,
      earlierCents: sql<number | null>`earlier.cents`,
      currency: publicSales.currency,
      soldOn,
      handle: publicSales.buyerHandle,
      displayName: publicSales.buyerName,
    })
    .from(chosen)
    .innerJoin(publicSales, eq(id, chosen.id))
    .leftJoin(cards, eq(cards.id, cardId))
    .leftJoin(sealedProducts, eq(sealedProducts.id, sealedProductId))
    .leftJoin(earlier, sql`earlier.id = ${id}`)
    .orderBy(...newestFirst);
  const { page, next } = cutSales(rows, limit);
  return {
    sales: page.map(({ id: _id, handle, displayName, grader, grade, ...sale }) => ({
      ...sale,
      slab: slabOf({ grader, grade }),
      buyer: handle === null || displayName === null ? null : { handle, displayName },
    })),
    next,
    showBar: bar.isOn && (await hasSales(db, bar)),
  };
}

/** Whether there were enough of them in the last days. By whole days, like all sales that leave a list (D32). */
async function hasSales(
  db: Pick<Database, 'select'>,
  { fromSales, days }: { fromSales: number; days: number },
): Promise<boolean> {
  // Nothing is completed before it is paid, so this changes nothing. The feed has an index for it.
  const isLate = sql`${publicSales.completedAt} >= (${firstDayOf(days)}) at time zone 'UTC'`;
  const found = await db
    .select({ id: publicSales.id })
    .from(publicSales)
    .where(and(isWithin(days), isLate))
    .limit(fromSales);
  return found.length === fromSales;
}

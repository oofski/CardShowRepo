import { businessConfig } from '@app/config';
import { type cards, type Database, publicSales } from '@app/db';
import type { Grader, Slab } from '@app/domain';
import { type CompsProvider, compsWords, ebay, fanaticsCollect } from '@app/providers';
import { and, desc, eq, type SQL, sql } from 'drizzle-orm';

import type { Page } from './pages.ts';
import { hasSlab, slabOf } from './slabs.ts';

// Everything here reads the view of public sales, and never a table with a buyer (D32).

const SITES: Record<CompsProvider['id'], CompsProvider> = {
  ebay,
  fanatics_collect: fanaticsCollect,
};

const { days, newestSellers, typicalFromSellers, sites } = businessConfig.comps;

/** What counts on the page of a card. */
export const isRecent = sql`${publicSales.soldAt} > now() - make_interval(days => ${days})`;
/** The day of the payment. The time would lead to one listing. */
export const soldOn = sql<string>`to_char(${publicSales.soldAt} at time zone 'UTC', 'YYYY-MM-DD')`;

/** A page of sales that were loaded with one more. Its mark is an id, because a time would tell too much. */
export function cutSales<R extends { id: string }>(rows: readonly R[], limit: number) {
  const page = rows.slice(0, limit);
  return { page, next: rows.length > limit ? (page.at(-1)?.id ?? null) : null };
}

/** The sales of a card, the newest first, and where to look for more. */
export async function loadComps(
  db: Pick<Database, 'select'>,
  card: typeof cards.$inferSelect,
  slab: Slab | null | undefined,
  { after, limit }: Page,
) {
  const { soldAt, id } = publicSales;
  const fits = and(eq(publicSales.cardId, card.id), hasSlab(publicSales, slab), isRecent);
  // A mark that is none of these sales gives an empty page.
  const last = sql`(select ${soldAt}, ${id} from ${publicSales} where ${fits} and ${id} = ${after})`;
  const rows = await db
    .select({
      id,
      grader: publicSales.grader,
      grade: publicSales.grade,
      totalCents: publicSales.totalCents,
      soldOn,
    })
    .from(publicSales)
    .where(and(fits, after === undefined ? undefined : sql`(${soldAt}, ${id}) < ${last}`))
    .orderBy(desc(soldAt), desc(id))
    .limit(limit + 1);
  const { page, next } = cutSales(rows, limit);
  const wanted = { card, slab: slab ?? null };
  return {
    card,
    currency: 'USD' as const,
    days,
    sales: page.map((sale) => ({
      source: 'own' as const,
      slab: slabOf(sale),
      totalCents: sale.totalCents,
      soldOn: sale.soldOn,
    })),
    next,
    elsewhere: {
      words: compsWords(wanted),
      sites: sites.map((site) => ({ site: SITES[site].name, ...SITES[site].linkFor(wanted) })),
    },
  };
}

interface Summary extends Record<string, unknown> {
  grader: Grader | null;
  grade: string | null;
  count: number;
  sellers: number;
  typical: [number, number, number];
  since: string;
  last_cents: number;
  last_sold_on: string;
}

/**
 * The sales of one card or box by grade. The typical price is made of the newest sale of each seller, so that
 * nobody can make one up alone. There is no rule about the buyers, because its effect would show who they are.
 */
export async function summarizeSales(db: Pick<Database, 'execute'>, isIt: SQL) {
  const newestFirst = sql`order by sold_at desc, id desc`;
  const isNewest = sql`filter (where place <= ${newestSellers})`;
  const { rows } = await db.execute<Summary>(sql`
    with sold as (
      select grader, grade, total_cents, sold_at, id, ${soldOn} as sold_on,
        row_number() over (partition by grader, grade, seller_id ${newestFirst}) as of_seller
      from ${publicSales} where ${isIt} and ${isRecent}
    ), ranked as (
      select *, case when of_seller = 1 then
        row_number() over (partition by grader, grade, of_seller ${newestFirst}) end as place
      from sold
    )
    select grader, grade, count(*)::int as count, (count(*) ${isNewest})::int as sellers,
      percentile_disc(array[0.25, 0.5, 0.75]) within group (order by total_cents) ${isNewest} as typical,
      min(sold_on) ${isNewest} as since, max(sold_on) as last_sold_on,
      (array_agg(total_cents ${newestFirst}))[1] as last_cents
    from ranked group by grader, grade`);
  return rows.map(({ count, sellers, typical, since, ...row }) => {
    const [lowCents, medianCents, highCents] = typical;
    const hasTypical = sellers >= typicalFromSellers;
    return {
      slab: slabOf(row),
      count,
      lastCents: row.last_cents,
      lastSoldOn: row.last_sold_on,
      typical: hasTypical ? { lowCents, medianCents, highCents, sellers, since } : null,
    };
  });
}

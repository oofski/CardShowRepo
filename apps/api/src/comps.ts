import { businessConfig } from '@app/config';
import { cards, type Database, items, publicSales } from '@app/db';
import type { Grader, Slab } from '@app/domain';
import { type CompsProvider, compsWords, ebay, fanaticsCollect } from '@app/providers';
import { and, desc, eq, type SQL, sql } from 'drizzle-orm';

import { sharedIdOf } from './catalog.ts';
import type { Page } from './pages.ts';
import { hasSlab, slabOf } from './slabs.ts';

// All sales in here come from the view of public sales, and never from a table with a buyer (D32).

type Reader = Pick<Database, 'select' | '$count'>;
type CardRow = typeof cards.$inferSelect;

const SITES: Record<CompsProvider['id'], CompsProvider> = {
  ebay,
  fanatics_collect: fanaticsCollect,
};

const { days, newestSellers, typicalFromSellers, sites } = businessConfig.comps;

/** Midnight in UTC, without a time zone, so that a day has 24 hours wherever the database is. */
export const today = sql`date_trunc('day', now() at time zone 'UTC')`;
/** The first of so many days. Today is the last one. */
export const firstDayOf = (count: number) => sql`${today} - make_interval(days => ${count - 1})`;
/**
 * The sales of so many days. A sale leaves at midnight: whoever sees it leave at the second of its payment knows
 * that time (D32).
 */
export const isWithin = (count: number) =>
  sql`${publicSales.soldAt} >= (${firstDayOf(count)}) at time zone 'UTC'`;
/** What counts on the page of a card. */
export const isRecent = isWithin(days);
/** The day of the payment. The time would lead to one listing. */
export const soldOn = sql<string>`to_char(${publicSales.soldAt} at time zone 'UTC', 'YYYY-MM-DD')`;

/** A page of sales that were loaded with one more. Its mark is an id, because a time would tell too much. */
export function cutSales<R extends { id: string }>(rows: readonly R[], limit: number) {
  const page = rows.slice(0, limit);
  return { page, next: rows.length > limit ? (page.at(-1)?.id ?? null) : null };
}

/** Where to look for more. */
const elsewhereFor = (wanted: Parameters<typeof compsWords>[0]) => ({
  words: compsWords(wanted),
  sites: sites.map((site) => ({ site: SITES[site].name, ...SITES[site].linkFor(wanted) })),
});

/** The sales of a card, the newest first. `soldAs`: the id that the card has for everybody, when it is another one. */
export async function loadComps(
  db: Reader,
  card: CardRow,
  slab: Slab | null | undefined,
  { after, limit }: Page,
  soldAs = card.id,
) {
  const { soldAt, id } = publicSales;
  const fits = and(eq(publicSales.cardId, soldAs), hasSlab(publicSales, slab), isRecent);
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
  const isAll = after === undefined && next === null;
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
    count: isAll ? page.length : await db.$count(publicSales, fits),
    next,
    elsewhere: elsewhereFor({ card, slab: slab ?? null }),
  };
}

/** The same for an item, also while only its seller sees it. undefined = it was deleted at this moment. */
export async function loadItemComps(db: Reader, itemId: string, page: Page) {
  const [item] = await db
    .select({ card: cards, grader: items.grader, grade: items.grade })
    .from(items)
    .leftJoin(cards, eq(cards.id, items.cardId))
    .where(eq(items.id, itemId));
  if (item === undefined) return undefined;
  const { card, grader } = item;
  const nothing = { currency: 'USD' as const, days, sales: [], count: 0, next: null };
  // It has no name yet, or it is a box.
  if (card === null) return { card, ...nothing, elsewhere: { words: '', sites: [] } };
  const slab = slabOf(item);
  // A slab whose grade nobody knows is not a raw card, and no sale is about the same copy.
  if (grader !== null && slab === null) {
    return { card, ...nothing, elsewhere: elsewhereFor({ card, slab }) };
  }
  return loadComps(db, card, slab, page, await sharedIdOf(db, card));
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

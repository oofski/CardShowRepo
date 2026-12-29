import { businessConfig } from '@app/config';
import { type Database, publicSales } from '@app/db';
import type { Slab } from '@app/domain';
import { and, eq, sql } from 'drizzle-orm';

import { firstDayOf, isWithin, soldOn, today } from './comps.ts';
import { hasSlab } from './slabs.ts';

/** How far back somebody can look, in days. */
const DAYS = { '30d': 30, '90d': 90, '1y': 365 } as const;
export type Range = keyof typeof DAYS;
export const RANGES = Object.keys(DAYS) as [Range, ...Range[]];

/** One grade of a card, or null for the copies without a slab. So two grades never mix. A box has none. */
type Product = { cardId: string; slab: Slab | null } | { sealedProductId: string };

interface Found extends Record<string, unknown> {
  from: string;
  to: string;
  count: number;
  high_cents: number | null;
  low_cents: number | null;
  /** null = there is none. */
  points: { soldOn: string; totalCents: number }[] | null;
}

/**
 * What one card or box was sold for, day by day, from the view of public sales (D32). It has no mark for a sale, and
 * the sales of one day come by price: their order by time would tell which was first. The last sale follows the same
 * order for that reason. The lists in comps.ts still go by time. All in one query, so that every number is about the
 * same sales.
 */
export async function loadSalesHistory(
  db: Pick<Database, 'execute'>,
  product: Product,
  range: Range,
) {
  const isIt =
    'cardId' in product
      ? and(eq(publicSales.cardId, product.cardId), hasSlab(publicSales, product.slab))
      : eq(publicSales.sealedProductId, product.sealedProductId);
  const days = DAYS[range];
  const asDay = (moment: typeof today) => sql`to_char(${moment}, 'YYYY-MM-DD')`;
  const newestFirst = sql`order by sold_on desc, total_cents desc`;
  const { rows } = await db.execute<Found>(sql`
    with sold as (
      select ${publicSales.totalCents} as total_cents, ${soldOn} as sold_on
      from ${publicSales} where ${isIt} and ${isWithin(days)}
    ), point as (
      select * from sold ${newestFirst} limit ${businessConfig.comps.historyPoints}
    )
    select ${asDay(firstDayOf(days))} as "from", ${asDay(today)} as "to", count(*)::int as count,
      max(total_cents) as high_cents, min(total_cents) as low_cents,
      (select json_agg(json_build_object('soldOn', sold_on, 'totalCents', total_cents) ${newestFirst})
        from point) as points
    from sold`);
  const [found] = rows;
  if (found === undefined) throw new Error('A count has no row');
  const { from, to, count } = found;
  const points = found.points ?? [];
  return {
    currency: 'USD' as const,
    range,
    from,
    to,
    count,
    highCents: found.high_cents,
    lowCents: found.low_cents,
    last: points[0] ?? null,
    points: points.map((point) => ({ ...point, source: 'own' as const })),
    leftOut: count - points.length,
  };
}

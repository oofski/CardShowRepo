import { type Database, sales } from '@app/db';
import { lastDays, REPORTED_STATES } from '@app/domain';
import { and, inArray, sql } from 'drizzle-orm';

import { countRows, total } from './count-rows.ts';
import { salesOf } from './sales.ts';

/** Today and the six days before it. */
const LATELY = { days: 7, step: 1 };

/**
 * What a shop has taken on each of the last days, at the booth and online, as in its report: from the payment on, and without
 * what went back.
 */
export async function loadSoldLately(
  db: Pick<Database, 'select'>,
  sellerId: string,
  timeZone: string,
  now = new Date(),
) {
  const slots = lastDays(LATELY, timeZone, now);
  const sold = await countRows(db, slots, {
    table: sales,
    time: sales.soldAt,
    where: and(salesOf({ sellerId }), inArray(sales.state, [...REPORTED_STATES])),
    cents: total(sql`sum(${sales.chargedCents})`),
  });
  return {
    timeZone,
    days: slots.map(({ from }, index) => {
      const { count, cents } = sold(index);
      return { date: from, count, revenueCents: cents };
    }),
  };
}

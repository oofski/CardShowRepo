import type { Database } from '@app/db';
import type { Slot } from '@app/domain';
import { and, count, gte, lt, type SQL, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';

/** Postgres adds integers up in a bigint, and the driver returns that as text. */
export const total = (sum: SQL) => sql`coalesce(${sum}, 0)`.mapWith(Number);

export interface Rows {
  table: PgTable;
  time: PgColumn;
  where?: SQL | undefined;
  cents?: SQL<number>;
}

/** How many rows are in each of these pieces of time, which follow one another. Postgres knows other names of places. */
export async function countRows(
  db: Pick<Database, 'select'>,
  slots: readonly Slot[],
  { table, time, where, cents = sql<number>`0` }: Rows,
): Promise<(index: number) => { count: number; cents: number }> {
  const [first, last] = [slots[0], slots.at(-1)];
  if (first === undefined || last === undefined) throw new Error('Nothing to count in');
  const starts = `{${slots.map(({ startsAt }) => startsAt.toISOString()).join(',')}}`;
  const rows = await db
    .select({
      slot: sql<number>`width_bucket(${time}, ${starts}::timestamptz[])`, // from 1 on
      count: count(),
      cents,
    })
    .from(table)
    .where(and(gte(time, first.startsAt), lt(time, last.endsAt), where))
    .groupBy(sql`1`);
  const found = new Map(rows.map((row) => [row.slot - 1, row]));
  return (index) => found.get(index) ?? { count: 0, cents: 0 };
}

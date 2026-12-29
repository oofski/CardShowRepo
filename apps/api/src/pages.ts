import { SQL, sql } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';

import { badQuery } from './errors.ts';

export interface Page {
  after?: string | undefined;
  limit: number;
}

/** Where a row stands in a list that is sorted by a time and then by its id. */
interface Place {
  id: string;
  microseconds: string;
}

/** Of a time or a day. A Date only has milliseconds. */
export const microsecondsOf = (time: PgColumn | SQL) =>
  sql<string>`(extract(epoch from ${time}) * 1000000)::bigint::text`;

/** One page of rows that were loaded with one more, and where the next one begins. */
export function cutPage<R>(rows: readonly R[], limit: number, placeOf: (row: R) => Place) {
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  return {
    rows: rows.slice(0, limit),
    next: last === undefined ? null : writeCursor(placeOf(last)),
  };
}

const writeCursor = ({ microseconds, id }: Place): string =>
  Buffer.from(`${microseconds}|${id}`).toString('base64url');

const CURSOR = /^(\d{1,16})\|([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** The rows after the end of a page, newest first. */
export function comesAfter(
  time: PgColumn | SQL,
  id: PgColumn,
  cursor: string | undefined,
): SQL | undefined {
  if (cursor === undefined) return undefined;
  const [, microseconds, lastId] = CURSOR.exec(Buffer.from(cursor, 'base64url').toString()) ?? [];
  if (microseconds === undefined || lastId === undefined) throw badQuery('/after', 'not_a_cursor');
  const last = sql`timestamptz 'epoch' + ${microseconds}::bigint * interval '1 microsecond'`;
  // A day has no time zone, and stands in the cursor as its beginning in UTC.
  const isDay = !(time instanceof SQL) && time.getSQLType() === 'date';
  const place = isDay ? sql`((${last}) at time zone 'UTC')::date` : last;
  return sql`(${time}, ${id}) < (${place}, ${lastId}::uuid)`;
}

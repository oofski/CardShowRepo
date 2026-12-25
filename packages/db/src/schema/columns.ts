import { type Column, sql } from 'drizzle-orm';
import { check, timestamp, uuid } from 'drizzle-orm/pg-core';

/** A moment in UTC, as a Date. */
export const moment = () => timestamp({ withTimezone: true });

/** Every table has these three. A function, because drizzle ties each column to one table. */
export const standardColumns = () => ({
  id: uuid().primaryKey().defaultRandom(),
  createdAt: moment().notNull().defaultNow(),
  updatedAt: moment()
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

/** Only values from a list in packages/domain. A new value there needs a migration; db:check says so. */
export const oneOf = (name: string, column: Column, values: readonly string[]) =>
  check(name, sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(', '))})`);

import { timestamp, uuid } from 'drizzle-orm/pg-core';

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

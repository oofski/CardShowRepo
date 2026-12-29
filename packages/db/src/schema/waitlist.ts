import { boolean, text } from 'drizzle-orm/pg-core';

import { appSchema } from './app-schema.ts';
import { standardColumns } from './columns.ts';

/**
 * Who wants to hear when the app opens. They have no account, and nobody has checked that the address is theirs. A
 * second time only adds what was missing. created_at is the first time, and the row goes keepDays after it.
 */
export const waitlist = appSchema.table('waitlist', {
  ...standardColumns(),
  /** Lower case. Without a check: Postgres logs a row that a check refuses. */
  email: text().notNull().unique('waitlist_email_unique'),
  /** Of the United States, as +12025550100, and only when they typed one. */
  phone: text(),
  /** The form asks for these three and for the place no more. */
  sells: boolean().notNull(),
  buys: boolean().notNull(),
  runsShows: boolean().notNull(),
  /** A city or a show, as they typed it. */
  place: text(),
});

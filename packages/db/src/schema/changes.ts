import { CHANGE_PLACES, CHANGE_STATES } from '@app/domain';
import { sql } from 'drizzle-orm';
import { check, text, uuid } from 'drizzle-orm/pg-core';

import { users } from './accounts.ts';
import { appSchema } from './app-schema.ts';
import { oneOf, standardColumns } from './columns.ts';

/**
 * What the owner wants to be different in the app. Whoever works on the app reads it, and writes down how far it is. The
 * texts are private, so they are in no log and not in audit_log.
 */
export const changeRequests = appSchema.table(
  'change_requests',
  {
    ...standardColumns(),
    madeBy: uuid()
      .notNull()
      .references(() => users.id),
    text: text().notNull(),
    place: text({ enum: CHANGE_PLACES }).notNull(),
    state: text({ enum: CHANGE_STATES }).notNull().default('new'),
    /** The version of the app that brought it: 1.2.0. */
    version: text(),
    /** What we say about it. */
    answer: text(),
  },
  (table) => [
    oneOf('change_requests_place_check', table.place, CHANGE_PLACES),
    oneOf('change_requests_state_check', table.state, CHANGE_STATES),
    check(
      'change_requests_version_check',
      sql`(${table.state} = 'live') = (${table.version} is not null)`,
    ),
  ],
);

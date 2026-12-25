import { BOOTH_STATES } from '@app/domain';
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, text, unique, uuid } from 'drizzle-orm/pg-core';

import { sellerAccounts, users } from './accounts.ts';
import { appSchema } from './app-schema.ts';
import { moment, oneOf, standardColumns } from './columns.ts';

export const shows = appSchema.table(
  'shows',
  {
    ...standardColumns(),
    name: text().notNull(),
    venue: text().notNull(),
    city: text().notNull(),
    /** The state, or what a country has in its place. */
    region: text().notNull(),
    /** An IANA name such as America/Chicago. Only Node calculates with it: Postgres knows other names. */
    timeZone: text().notNull(),
    /** When it opens and closes on each day, in UTC. */
    days: jsonb().$type<readonly { opensAt: string; closesAt: string }[]>().notNull(),
    /** The first opening and the last closing in days. */
    startsAt: moment().notNull(),
    endsAt: moment().notNull(),
    /** The official page. Tickets and special hours belong there. */
    website: text(),
    /** Can run this one show. null = only admins. */
    organizerUserId: uuid().references(() => users.id),
    cancelledAt: moment(),
    /** Goes up with every change, as for items. */
    version: integer().notNull().default(1),
  },
  (table) => [
    index('shows_ends_at_index').on(table.endsAt),
    index('shows_organizer_user_id_index').on(table.organizerUserId),
    check('shows_time_check', sql`${table.startsAt} < ${table.endsAt}`),
    check('shows_time_zone_check', sql`${table.timeZone} like '%/%'`),
    check('shows_website_check', sql`${table.website} like 'https://%'`),
  ],
);

/** A seller at a show. The same table can appear twice, because dealers share tables. */
export const booths = appSchema.table(
  'booths',
  {
    ...standardColumns(),
    showId: uuid()
      .notNull()
      .references(() => shows.id),
    sellerId: uuid()
      .notNull()
      .references(() => sellerAccounts.id),
    /** 214, 214-216, A12 or Lobby. null = not known yet: some shows tell it on the day. */
    tableNumber: text(),
    status: text({ enum: BOOTH_STATES }).notNull(),
    /**
     * The show has named or confirmed the seller. When it moves to other days it asks the sellers again,
     * and then this says whether it still has to confirm the one who accepts.
     */
    showAgrees: boolean().notNull(),
  },
  (table) => [
    unique('booths_show_id_seller_id_unique').on(table.showId, table.sellerId),
    index('booths_seller_id_index').on(table.sellerId),
    oneOf('booths_status_check', table.status, BOOTH_STATES),
    check('booths_table_number_check', sql`${table.tableNumber} <> ''`),
  ],
);

/**
 * The booths that everyone may see: agreed by the seller, at a show that is not over or cancelled, and of a
 * seller who is not suspended. Everything that is public about booths reads this and never the table.
 *
 * is_next: no other show of the seller ends before this one starts, so this is where the items for "the
 * next show" are. When two shows overlap, both are next.
 */
export const publicBooths = appSchema
  .view('public_booths', {
    id: uuid().notNull(),
    showId: uuid().notNull(),
    sellerId: uuid().notNull(),
    tableNumber: text(),
    isConfirmed: boolean().notNull(),
    isNext: boolean().notNull(),
    startsAt: moment().notNull(),
    endsAt: moment().notNull(),
  })
  .as(
    sql`select b.id, b.show_id, b.seller_id, b.table_number, b.status = 'confirmed' as is_confirmed,
      not exists (
        select 1 from app.booths other join app.shows earlier on earlier.id = other.show_id
        where other.seller_id = b.seller_id and other.id <> b.id
          and other.status in ('claimed', 'confirmed')
          and earlier.cancelled_at is null
          and earlier.ends_at > now() and earlier.ends_at <= s.starts_at
      ) as is_next,
      s.starts_at, s.ends_at
    from app.booths b
    join app.shows s on s.id = b.show_id
    join app.seller_accounts a on a.id = b.seller_id
    join app.users u on u.id = a.owner_user_id
    where b.status in ('claimed', 'confirmed') and s.cancelled_at is null and s.ends_at > now()
      and u.status = 'active'`,
  );

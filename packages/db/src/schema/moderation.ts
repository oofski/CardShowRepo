import { NOTICE_KINDS, NOTICE_STATES, REPORT_REASONS } from '@app/domain';
import { sql } from 'drizzle-orm';
import { check, index, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { users } from './accounts.ts';
import { ratings } from './aftercare.ts';
import { appSchema } from './app-schema.ts';
import { cards } from './catalog.ts';
import { moment, oneOf, standardColumns } from './columns.ts';
import { items } from './inventory.ts';

/** What an admin did, as the person reads it, and their one answer. Texts are as private as a message. */
export const notices = appSchema.table(
  'notices',
  {
    ...standardColumns(),
    /** Who reads it: for an item the owner of the seller account. */
    userId: uuid()
      .notNull()
      .references(() => users.id),
    kind: text({ enum: NOTICE_KINDS }).notNull(),
    reason: text({ enum: REPORT_REASONS }).notNull(),
    note: text().notNull(),
    /** null also when the seller has deleted it after it was put back. */
    itemId: uuid().references(() => items.id, { onDelete: 'set null' }),
    ratingId: uuid().references(() => ratings.id),
    /** What the item was called. */
    about: text(),
    /** The admin. The person never learns who. */
    madeBy: uuid()
      .notNull()
      .references(() => users.id),
    status: text({ enum: NOTICE_STATES }).notNull().default('sent'),
    answer: text(),
    answeredAt: moment(),
    decidedBy: uuid().references(() => users.id),
    decisionNote: text(),
    decidedAt: moment(),
  },
  (table) => [
    index('notices_rating_index')
      .on(table.ratingId)
      .where(sql`${table.ratingId} is not null`),
    index('notices_user_index').on(table.userId, table.createdAt, table.id),
    index('notices_answered_index')
      .on(table.answeredAt, table.id)
      .where(sql`${table.status} = 'answered'`),
    uniqueIndex('notices_one_removal')
      .on(table.itemId)
      .where(sql`${table.kind} = 'item_removed' and ${table.status} <> 'withdrawn'`),
    uniqueIndex('notices_one_suspension')
      .on(table.userId)
      .where(sql`${table.kind} = 'suspended' and ${table.status} <> 'withdrawn'`),
    oneOf('notices_kind_check', table.kind, NOTICE_KINDS),
    oneOf('notices_reason_check', table.reason, REPORT_REASONS),
    oneOf('notices_status_check', table.status, NOTICE_STATES),
    check(
      'notices_answer_check',
      sql`(${table.answer} is null) = (${table.answeredAt} is null)
        and (${table.status} <> 'sent' or ${table.answer} is null)
        and (${table.status} not in ('answered', 'kept') or ${table.answer} is not null)`,
    ),
    check(
      'notices_decided_check',
      sql`(${table.status} in ('kept', 'withdrawn')) = (${table.decidedAt} is not null)
        and (${table.decidedAt} is null) = (${table.decidedBy} is null)`,
    ),
    check(
      'notices_about_check',
      sql`(${table.kind} = 'item_removed') = (${table.about} is not null)
        and (${table.kind} = 'item_removed' or ${table.itemId} is null)
        and (${table.kind} = 'rating_removed') = (${table.ratingId} is not null)`,
    ),
  ],
);

/**
 * A card that was the same as another one. Whoever has its old link gets the other one, and so does whoever types its name.
 * When there is a card with that name too, the key ends with "|" and the id, so that the name is free.
 */
export const cardJoins = appSchema.table(
  'card_joins',
  {
    ...standardColumns(),
    /** The id of the card that is gone. */
    id: uuid().primaryKey(),
    intoCardId: uuid()
      .notNull()
      .references(() => cards.id),
    identityKey: text().notNull().unique('card_joins_identity_key_unique'),
    madeBy: uuid()
      .notNull()
      .references(() => users.id),
  },
  (table) => [index('card_joins_into_card_id_index').on(table.intoCardId)],
);

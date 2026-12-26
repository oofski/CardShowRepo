import { REPORT_REASONS, REPORT_SUBJECTS } from '@app/domain';
import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { sellerAccounts, users } from './accounts.ts';
import { appSchema } from './app-schema.ts';
import { moment, oneOf, standardColumns } from './columns.ts';
import { items } from './inventory.ts';

/** A conversation between a buyer and a seller about one item. All their offers for it belong to it too. */
export const threads = appSchema.table(
  'threads',
  {
    ...standardColumns(),
    /** null = the seller has deleted the item. */
    itemId: uuid().references(() => items.id, { onDelete: 'set null' }),
    sellerId: uuid()
      .notNull()
      .references(() => sellerAccounts.id),
    buyerId: uuid()
      .notNull()
      .references(() => users.id),
    /** What the item was when the conversation began. */
    about: text().notNull(),
    /** Also the number of the last message. 0 = there is only an offer so far. */
    messageCount: integer().notNull().default(0),
    lastMessageAt: moment(),
  },
  (table) => [
    unique('threads_item_id_buyer_id_unique').on(table.itemId, table.buyerId),
    index('threads_buyer_index')
      .on(table.buyerId, table.lastMessageAt, table.id)
      .where(sql`${table.messageCount} > 0`),
    index('threads_seller_index')
      .on(table.sellerId, table.lastMessageAt, table.id)
      .where(sql`${table.messageCount} > 0`),
  ],
);

/** Never changed and never deleted. A body belongs in no log, error, job or audit_log (ground rule 8). */
export const messages = appSchema.table(
  'messages',
  {
    ...standardColumns(),
    threadId: uuid()
      .notNull()
      .references(() => threads.id),
    /** The buyer of the thread. Anyone else wrote for the seller. */
    senderId: uuid()
      .notNull()
      .references(() => users.id),
    /** 1, 2, 3 in each thread. */
    number: integer().notNull(),
    body: text().notNull(),
  },
  (table) => [unique('messages_thread_id_number_unique').on(table.threadId, table.number)],
);

/** Between two people, and it works in both directions. The owner stands for a seller account. */
export const blocks = appSchema.table(
  'blocks',
  {
    ...standardColumns(),
    blockerId: uuid()
      .notNull()
      .references(() => users.id),
    blockedId: uuid()
      .notNull()
      .references(() => users.id),
  },
  (table) => [
    unique('blocks_blocker_id_blocked_id_unique').on(table.blockerId, table.blockedId),
    check('blocks_not_self_check', sql`${table.blockerId} <> ${table.blockedId}`),
  ],
);

export const reports = appSchema.table(
  'reports',
  {
    ...standardColumns(),
    reporterId: uuid()
      .notNull()
      .references(() => users.id),
    subject: text({ enum: REPORT_SUBJECTS }).notNull(),
    /** An item, a message or a user. Without a foreign key, because a seller can delete the item. */
    subjectId: uuid().notNull(),
    /** Whom it is about: the owner of the seller account, or who wrote the message. */
    reportedUserId: uuid()
      .notNull()
      .references(() => users.id),
    reason: text({ enum: REPORT_REASONS }).notNull(),
    /** As private as a message. */
    note: text(),
    /** What everyone saw of the item at that moment, because the seller can change it. */
    listing: jsonb().$type<Record<string, unknown>>(),
    /** null = nobody has decided yet. */
    closedAt: moment(),
  },
  (table) => [
    uniqueIndex('reports_one_open')
      .on(table.reporterId, table.subject, table.subjectId)
      .where(sql`${table.closedAt} is null`),
    oneOf('reports_subject_check', table.subject, REPORT_SUBJECTS),
    oneOf('reports_reason_check', table.reason, REPORT_REASONS),
  ],
);

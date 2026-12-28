import { type CardIdentity, GRADERS, NEWS_KINDS, WANT_COPIES } from '@app/domain';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { sellerAccounts, users } from './accounts.ts';
import { appSchema } from './app-schema.ts';
import { moment, oneOf, standardColumns } from './columns.ts';
import { shows } from './shows.ts';

const user = () =>
  uuid()
    .notNull()
    .references(() => users.id);
const currency = () =>
  text({ enum: ['USD'] })
    .notNull()
    .default('USD');

/** What someone should know. Only tell() writes one, in the transaction of what has happened. */
export const notifications = appSchema.table(
  'notifications',
  {
    ...standardColumns(),
    userId: user(),
    kind: text({ enum: NEWS_KINDS }).notNull(),
    /** For whom they work in this matter. null = it is about themselves. */
    sellerId: uuid().references(() => sellerAccounts.id),
    /** What unread news of one kind is put together by. In no answer. */
    groupId: uuid().notNull(),
    /** What it opens. Without a foreign key, because its table follows from the kind. */
    refId: uuid().notNull(),
    count: integer().notNull().default(1),
    happenedAt: moment()
      .notNull()
      .default(sql`clock_timestamp()`),
    readAt: moment(),
    /** When it goes to a phone. null = never, or done. */
    sendAt: moment(),
    sentAt: moment(),
  },
  (table) => [
    uniqueIndex('notifications_one_unread')
      .on(table.userId, table.kind, table.groupId)
      .where(sql`${table.readAt} is null`),
    index('notifications_user_index').on(table.userId, table.happenedAt, table.id),
    index('notifications_due_index')
      .on(table.sendAt)
      .where(sql`${table.sendAt} is not null`),
    oneOf('notifications_kind_check', table.kind, NEWS_KINDS),
    check('notifications_count_check', sql`${table.count} > 0`),
    check('notifications_send_check', sql`${table.sendAt} is null or ${table.readAt} is null`),
  ],
);

/** A phone that gets news while the app is closed. Its address is a secret: whoever has it can write to the phone. */
export const pushDevices = appSchema.table(
  'push_devices',
  {
    ...standardColumns(),
    /** Whoever has signed in on it last. updatedAt is when the app on it was last open. */
    userId: user(),
    endpoint: text().notNull().unique(),
    p256dh: text().notNull(),
    auth: text().notNull(),
  },
  (table) => [
    index('push_devices_user_index').on(table.userId),
    check('push_devices_endpoint_check', sql`length(${table.endpoint}) <= 1000`),
  ],
);

/** A card that someone looks for, and with a price their price alert. Nobody else ever sees one. */
export const wantItems = appSchema.table(
  'want_items',
  {
    ...standardColumns(),
    userId: user(),
    /** cardIdentityKey() of the card, and not its id: the card may not be in the catalog yet, or go again. */
    productKey: text().notNull(),
    card: jsonb().$type<CardIdentity>().notNull(),
    copy: text({ enum: WANT_COPIES }).notNull(),
    /** null = every grader. */
    grader: text({ enum: GRADERS }),
    /** null = every grade. */
    grade: text(),
    /** null = any price, and also Ask me and teasers. */
    maxPriceCents: integer(),
    currency: currency(),
  },
  (table) => [
    unique('want_items_once')
      .on(table.userId, table.productKey, table.copy, table.grader, table.grade)
      .nullsNotDistinct(),
    index('want_items_product_key_index').on(table.productKey),
    oneOf('want_items_copy_check', table.copy, WANT_COPIES),
    oneOf('want_items_grader_check', table.grader, GRADERS),
    check(
      'want_items_slab_check',
      sql`(${table.copy} = 'slab' or ${table.grader} is null) and (${table.grader} is not null or ${table.grade} is null)`,
    ),
    check('want_items_price_check', sql`${table.maxPriceCents} > 0`),
    check('want_items_currency_check', sql`${table.currency} = 'USD'`),
  ],
);

/**
 * Which item a want was told about. Without a foreign key to the item: it would lock hundreds of them while the
 * job writes, and nobody could sell them meanwhile.
 */
export const wantMatches = appSchema.table(
  'want_matches',
  {
    ...standardColumns(),
    wantId: uuid()
      .notNull()
      .references(() => wantItems.id, { onDelete: 'cascade' }),
    itemId: uuid().notNull(),
  },
  (table) => [unique('want_matches_want_id_item_id_unique').on(table.wantId, table.itemId)],
);

/** One of the three. */
export const follows = appSchema.table(
  'follows',
  {
    ...standardColumns(),
    userId: user(),
    sellerId: uuid().references(() => sellerAccounts.id),
    showId: uuid().references(() => shows.id),
    /** Without a foreign key: a follow that goes too would tell that the item was deleted, and not taken down. */
    itemId: uuid(),
    /** What the item was when they followed it. It can be private later, or gone. */
    itemTitle: text(),
    /** Whose the item is, for people who block the seller when it is gone. */
    itemSellerId: uuid().references(() => sellerAccounts.id),
    /** Of a seller: listings that are newer than this are news. */
    toldUntil: moment(),
    /** Of an item: the lowest price that they know. null = none, or Ask me. */
    lowPriceCents: integer(),
    /** Of an item: it was a teaser when they followed it, and they still have to hear that it is for sale. */
    knownAsTeaser: boolean().notNull().default(false),
    currency: currency(),
  },
  (table) => [
    unique('follows_once')
      .on(table.userId, table.sellerId, table.showId, table.itemId)
      .nullsNotDistinct(),
    index('follows_seller_id_index')
      .on(table.sellerId)
      .where(sql`${table.sellerId} is not null`),
    index('follows_show_id_index')
      .on(table.showId)
      .where(sql`${table.showId} is not null`),
    index('follows_item_id_index')
      .on(table.itemId)
      .where(sql`${table.itemId} is not null`),
    check(
      'follows_one_check',
      sql`num_nonnulls(${table.sellerId}, ${table.showId}, ${table.itemId}) = 1`,
    ),
    check('follows_seller_check', sql`(${table.sellerId} is null) = (${table.toldUntil} is null)`),
    check(
      'follows_item_check',
      sql`(${table.itemId} is null) = (${table.itemTitle} is null) and (${table.itemId} is null) = (${table.itemSellerId} is null)
        and (${table.itemId} is not null or ${table.lowPriceCents} is null)`,
    ),
    check('follows_price_check', sql`${table.lowPriceCents} >= 0`),
    check('follows_currency_check', sql`${table.currency} = 'USD'`),
  ],
);

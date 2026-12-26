import {
  DEAL_SIDES,
  EXPIRED_BECAUSE,
  OFFER_CHANNELS,
  OFFER_STATES,
  RELEASE_REASONS,
} from '@app/domain';
import { type Column, sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { sellerAccounts, users } from './accounts.ts';
import { appSchema } from './app-schema.ts';
import { moment, oneOf, standardColumns } from './columns.ts';
import { items } from './inventory.ts';
import { shows } from './shows.ts';

const currency = () =>
  text({ enum: ['USD'] })
    .notNull()
    .default('USD');
const isDollars = (name: string, column: Column) => check(name, sql`${column} = 'USD'`);

/**
 * One turn of a negotiation. Its terms never change: a counteroffer closes it and is a row of its own.
 * Nobody writes one without the lock of its item: see lockItem().
 */
export const offers = appSchema.table(
  'offers',
  {
    ...standardColumns(),
    itemId: uuid()
      .notNull()
      .references(() => items.id),
    /** That of the item, which never changes. Here for the list of the seller. */
    sellerId: uuid()
      .notNull()
      .references(() => sellerAccounts.id),
    /** Also when the seller made it. */
    buyerId: uuid()
      .notNull()
      .references(() => users.id),
    madeBy: text({ enum: DEAL_SIDES }).notNull(),
    /** Who of the seller made it or answered it last. The buyer never learns it (D24, Q43). */
    sellerUserId: uuid().references(() => users.id),
    /** The offer that this one answers. */
    parentOfferId: uuid(),
    /** What it was when the negotiation began. The item can be private or another card later. */
    itemTitle: text().notNull(),
    channel: text({ enum: OFFER_CHANNELS }).notNull(),
    /** The price of the item. What the buyer pays for shipping comes on top. */
    amountCents: integer().notNull(),
    currency: currency(),
    /** null at a booth. */
    shippingPaidBy: text({ enum: DEAL_SIDES }),
    shippingCents: integer().notNull().default(0),
    /** It can still say open when the time is up: see offerStatus(). */
    status: text({ enum: OFFER_STATES }).notNull().default('open'),
    expiredBecause: text({ enum: EXPIRED_BECAUSE }),
    expiresAt: moment().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'offers_parent_offer_id_fk',
      columns: [table.parentOfferId],
      foreignColumns: [table.id],
    }),
    unique('offers_one_answer').on(table.parentOfferId),
    uniqueIndex('offers_one_open')
      .on(table.itemId, table.buyerId)
      .where(sql`${table.status} = 'open'`),
    index('offers_item_id_buyer_id_index').on(table.itemId, table.buyerId),
    // The lists show the last turn of each negotiation.
    index('offers_seller_index')
      .on(table.sellerId, table.createdAt, table.id)
      .where(sql`${table.status} <> 'countered'`),
    index('offers_buyer_index')
      .on(table.buyerId, table.createdAt, table.id)
      .where(sql`${table.status} <> 'countered'`),
    index('offers_due_index')
      .on(table.expiresAt)
      .where(sql`${table.status} = 'open'`),
    oneOf('offers_made_by_check', table.madeBy, DEAL_SIDES),
    oneOf('offers_channel_check', table.channel, OFFER_CHANNELS),
    oneOf('offers_status_check', table.status, OFFER_STATES),
    oneOf('offers_expired_because_check', table.expiredBecause, EXPIRED_BECAUSE),
    oneOf('offers_shipping_paid_by_check', table.shippingPaidBy, DEAL_SIDES),
    check('offers_amount_check', sql`${table.amountCents} > 0`),
    isDollars('offers_currency_check', table.currency),
    check(
      'offers_expired_check',
      sql`(${table.status} = 'expired') = (${table.expiredBecause} is not null)`,
    ),
    check(
      'offers_first_check',
      sql`${table.madeBy} = 'buyer' or ${table.parentOfferId} is not null`,
    ),
    check(
      'offers_shipping_check',
      sql`case ${table.channel}
        when 'booth' then ${table.shippingPaidBy} is null and ${table.shippingCents} = 0
        else ${table.shippingPaidBy} is not null and ${table.shippingCents} >= 0
          and (${table.shippingPaidBy} = 'buyer') = (${table.shippingCents} > 0) end`,
    ),
  ],
);

/** An item that is held for a buyer (DEAL-8). Written under the lock of the item, like its offers. */
export const reservations = appSchema.table(
  'reservations',
  {
    ...standardColumns(),
    itemId: uuid()
      .notNull()
      .references(() => items.id),
    buyerId: uuid()
      .notNull()
      .references(() => users.id),
    offerId: uuid()
      .notNull()
      .references(() => offers.id),
    /** null = the clock does not end it, because a payment decides (M5). */
    expiresAt: moment(),
    /** It can still be null when the time is up: see isHeld(). */
    releasedAt: moment(),
    releaseReason: text({ enum: RELEASE_REASONS }),
  },
  (table) => [
    unique('reservations_offer_id_unique').on(table.offerId),
    uniqueIndex('reservations_one_active')
      .on(table.itemId)
      .where(sql`${table.releasedAt} is null`),
    index('reservations_item_id_index').on(table.itemId),
    index('reservations_buyer_id_index').on(table.buyerId),
    index('reservations_due_index')
      .on(table.expiresAt)
      .where(sql`${table.releasedAt} is null`),
    oneOf('reservations_release_reason_check', table.releaseReason, RELEASE_REASONS),
    check(
      'reservations_released_check',
      sql`(${table.releasedAt} is null) = (${table.releaseReason} is null)`,
    ),
  ],
);

/** An item that was sold at a booth. M5 adds what an online sale needs: fees, payment and shipping. */
export const sales = appSchema.table(
  'sales',
  {
    ...standardColumns(),
    /** Made from the item and the id that the phone gives the sale, so that it is saved once. */
    id: uuid().primaryKey(),
    itemId: uuid()
      .notNull()
      .references(() => items.id),
    sellerId: uuid()
      .notNull()
      .references(() => sellerAccounts.id),
    /** Who of the seller sold it. The buyer never learns it (D24, Q43). */
    soldBy: uuid()
      .notNull()
      .references(() => users.id),
    /** null = someone who paid at the table and whom we do not know. */
    buyerId: uuid().references(() => users.id),
    /** The accepted offer of this buyer. */
    offerId: uuid().references(() => offers.id),
    /** null = not at a show. */
    showId: uuid().references(() => shows.id),
    /** When it happened, as the phone says. It can have been offline until createdAt. */
    soldAt: moment().notNull(),
    /** All that the buyer gave, without tax. */
    priceCents: integer().notNull(),
    currency: currency(),
  },
  (table) => [
    unique('sales_item_id_unique').on(table.itemId),
    index('sales_seller_id_sold_at_index').on(table.sellerId, table.soldAt, table.id),
    index('sales_buyer_id_sold_at_index')
      .on(table.buyerId, table.soldAt, table.id)
      .where(sql`${table.buyerId} is not null`),
    check('sales_price_check', sql`${table.priceCents} >= 0`),
    isDollars('sales_currency_check', table.currency),
    check(
      'sales_buyer_check',
      sql`(${table.buyerId} is null) = (${table.offerId} is null)`, // nobody types in who bought it
    ),
  ],
);

/** What a seller paid for a table, gas and the like. Only the owner sees it (SELL-1, Q17). */
export const expenses = appSchema.table(
  'expenses',
  {
    ...standardColumns(),
    sellerId: uuid()
      .notNull()
      .references(() => sellerAccounts.id),
    showId: uuid().references(() => shows.id),
    /** A day in the calendar, so it needs no time zone. */
    spentOn: date().notNull(),
    amountCents: integer().notNull(),
    currency: currency(),
    /** Never in a log or in audit_log: it can have names. */
    note: text().notNull(),
  },
  (table) => [
    index('expenses_seller_id_spent_on_index').on(table.sellerId, table.spentOn, table.id),
    check('expenses_amount_check', sql`${table.amountCents} > 0`),
    isDollars('expenses_currency_check', table.currency),
  ],
);

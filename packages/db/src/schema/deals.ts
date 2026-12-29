import {
  DEAL_SIDES,
  DEAL_STATES,
  ENDED_BECAUSE,
  EXPIRED_BECAUSE,
  GRADERS,
  OFFER_CHANNELS,
  OFFER_STATES,
  PAYMENT_PROBLEMS,
  PAYMENT_STATES,
  RELEASE_REASONS,
} from '@app/domain';
import { type Column, sql } from 'drizzle-orm';
import {
  boolean,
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

import { addresses, sellerAccounts, users } from './accounts.ts';
import { appSchema } from './app-schema.ts';
import { moment, oneOf, standardColumns } from './columns.ts';
import { bids } from './bids.ts';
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
    /** The card at the payment provider that is charged when the seller accepts. Only of an online offer. */
    paymentMethodRef: text(),
    /** Who of the seller made it or answered it last. The buyer never learns it (D24, Q43). */
    sellerUserId: uuid().references(() => users.id),
    /** The offer that this one answers. */
    parentOfferId: uuid(),
    /** The bid that a seller has accepted with this item. Such an offer is accepted from the beginning. */
    bidId: uuid()
      .unique('offers_one_per_bid')
      .references(() => bids.id),
    /** What it was when the negotiation began. The item can be private or another card later. */
    itemTitle: text().notNull(),
    channel: text({ enum: OFFER_CHANNELS }).notNull(),
    /**
     * For a card that its owner only showed in their collection. The two settle it between them as at a table, so it has
     * no shipping and no payment card, but its own times and no sale at the end (D57). Its turns all have it.
     */
    inCollection: boolean().notNull().default(false),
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
      'offers_payment_method_check',
      sql`(${table.channel} = 'online' and ${table.madeBy} = 'buyer') = (${table.paymentMethodRef} is not null)`,
    ),
    check(
      'offers_collection_check',
      sql`not ${table.inCollection} or ${table.channel} = 'booth'`, // so nothing can charge a card for it
    ),
    check(
      'offers_first_check',
      sql`${table.madeBy} = 'buyer' or ${table.parentOfferId} is not null`,
    ),
    check(
      'offers_bid_check',
      sql`${table.bidId} is null or (${table.status} = 'accepted' and ${table.channel} = 'online'
        and ${table.madeBy} = 'buyer' and ${table.parentOfferId} is null)`,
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

/**
 * An item that was sold, at a booth or online. An online one begins when the offer is accepted, before anyone
 * has paid. Only moveSale() writes the states, under the lock of the item.
 */
export const sales = appSchema.table(
  'sales',
  {
    ...standardColumns(),
    /** At a booth made from the item and the id that the phone gives the sale, so that it is saved once. */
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
    channel: text({ enum: OFFER_CHANNELS }).notNull(),
    /** null = not at a show. */
    showId: uuid().references(() => shows.id),
    state: text({ enum: DEAL_STATES }).notNull(),
    paymentState: text({ enum: PAYMENT_STATES }).notNull(),
    /** Only while the payment has failed. Only the buyer reads it. */
    paymentProblem: text({ enum: PAYMENT_PROBLEMS }),
    /** When the clock ends the present state. No state that waits for someone can be without one. */
    dueAt: moment(),
    /**
     * When it happened, as the phone says. It can have been offline until createdAt. Online: when it was
     * paid, and null before.
     */
    soldAt: moment(),
    completedAt: moment(),
    endedBecause: text({ enum: ENDED_BECAUSE }),
    /** All that the buyer gave for the item, without tax. */
    priceCents: integer().notNull(),
    currency: currency(),
    /** null at a booth. */
    shippingPaidBy: text({ enum: DEAL_SIDES }),
    shippingCents: integer().notNull().default(0),
    // Fixed when the offer is accepted, with the plan of that moment. They never change later.
    processingCents: integer().notNull().default(0),
    appFeeCents: integer().notNull().default(0),
    /** What the buyer pays. */
    chargedCents: integer()
      .notNull()
      .generatedAlwaysAs(sql`price_cents + shipping_cents`),
    /** What the seller gets. */
    sellerCents: integer()
      .notNull()
      .generatedAlwaysAs(sql`price_cents + shipping_cents - processing_cents - app_fee_cents`),
    /** Whether everyone but the seller reads "anonymous" (DEAL-3, DEAL-9). Only the buyer changes it. */
    isAnonymous: boolean().notNull().default(true),
    /** Where the buyer wants it, as it was when the offer was accepted. */
    shipToId: uuid().references(() => addresses.id),
  },
  (table) => [
    // An item can be sold again after a deal that came to nothing.
    uniqueIndex('sales_one_per_item')
      .on(table.itemId)
      .where(sql`${table.state} not in ('refunded', 'cancelled')`),
    uniqueIndex('sales_one_online_per_offer')
      .on(table.offerId)
      .where(sql`${table.channel} = 'online'`),
    index('sales_item_id_index').on(table.itemId),
    // The feed, newest first.
    index('sales_public_index')
      .on(table.completedAt, table.id)
      .where(sql`${table.channel} = 'online' and ${table.state} = 'completed'`),
    index('sales_seller_id_sold_at_index').on(table.sellerId, table.soldAt, table.id),
    index('sales_buyer_id_sold_at_index')
      .on(table.buyerId, table.soldAt, table.id)
      .where(sql`${table.buyerId} is not null`),
    // What of a seller still runs. Every sale that is not over has a time at which the clock looks at it.
    index('sales_seller_running_index')
      .on(table.sellerId, table.soldAt, table.id)
      .where(sql`${table.dueAt} is not null`),
    index('sales_due_index')
      .on(table.dueAt)
      .where(sql`${table.dueAt} is not null`),
    oneOf('sales_channel_check', table.channel, OFFER_CHANNELS),
    oneOf('sales_payment_problem_check', table.paymentProblem, PAYMENT_PROBLEMS),
    oneOf('sales_ended_because_check', table.endedBecause, ENDED_BECAUSE),
    oneOf('sales_shipping_paid_by_check', table.shippingPaidBy, DEAL_SIDES),
    check('sales_price_check', sql`${table.priceCents} >= 0`),
    isDollars('sales_currency_check', table.currency),
    check(
      'sales_fees_check',
      sql`${table.processingCents} >= 0 and ${table.appFeeCents} >= 0 and ${table.sellerCents} >= 0`,
    ),
    check(
      'sales_buyer_check',
      sql`(${table.buyerId} is null) = (${table.offerId} is null)`, // nobody types in who bought it
    ),
    // What the deal and its money can be at the same time. It can never be refunded and paid out.
    check(
      'sales_state_check',
      sql`case ${table.state}
        when 'reserved' then ${table.paymentState} in ('processing', 'failed')
        when 'sold' then ${table.paymentState} = 'paid'
        when 'shipped' then ${table.paymentState} = 'paid'
        when 'delivered' then ${table.paymentState} = 'paid'
        when 'disputed' then ${table.paymentState} = 'paid'
        when 'completed' then ${table.paymentState} in ('payout_pending', 'paid_out') or ${table.channel} = 'booth'
        when 'refunded' then ${table.paymentState} in ('refund_pending', 'refunded')
        when 'cancelled' then ${table.paymentState} in ('cancelling', 'cancelled', 'refund_pending', 'refunded')
        else false end`,
    ),
    check(
      'sales_channel_shape_check',
      sql`case ${table.channel}
        when 'booth' then ${table.state} = 'completed' and ${table.paymentState} = 'none'
          and ${table.shippingPaidBy} is null and ${table.shipToId} is null
          and ${table.shippingCents} + ${table.processingCents} + ${table.appFeeCents} = 0
        else ${table.paymentState} <> 'none' and ${table.buyerId} is not null and ${table.showId} is null
          and ${table.shipToId} is not null and ${table.shippingPaidBy} is not null
          and (${table.shippingPaidBy} = 'buyer') = (${table.shippingCents} > 0) end`,
    ),
    check(
      'sales_due_check',
      sql`(${table.state} in ('completed', 'refunded', 'cancelled')) = (${table.dueAt} is null)`,
    ),
    check(
      'sales_ended_check',
      sql`(${table.state} in ('refunded', 'cancelled')) = (${table.endedBecause} is not null)`,
    ),
    check(
      'sales_sold_check',
      sql`(${table.state} in ('reserved', 'cancelled')) = (${table.soldAt} is null)`,
    ),
    check(
      'sales_completed_check',
      sql`${table.state} <> 'completed' or ${table.completedAt} is not null`,
    ),
    check(
      'sales_problem_check',
      sql`(${table.paymentState} = 'failed') = (${table.paymentProblem} is not null)`,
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

/**
 * The sales that everyone may see. Everything public about sales reads this and never the table. It has no buyer
 * of an anonymous sale, so no query can show one.
 */
export const publicSales = appSchema.view('public_sales', {
  id: uuid().notNull(),
  cardId: uuid(),
  sealedProductId: uuid(),
  grader: text({ enum: GRADERS }),
  grade: text(),
  sellerId: uuid().notNull(),
  totalCents: integer().notNull(),
  currency: text({ enum: ['USD'] }).notNull(),
  soldAt: moment().notNull(),
  completedAt: moment().notNull(),
  buyerHandle: text(),
  buyerName: text(),
}).as(sql`select s.id, i.card_id, i.sealed_product_id, i.grader, i.grade, s.seller_id,
      s.charged_cents as total_cents, s.currency, s.sold_at, s.completed_at,
      b.handle as buyer_handle, b.display_name as buyer_name
    from app.sales s
    join app.items i on i.id = s.item_id
    join app.seller_accounts a on a.id = s.seller_id
    join app.users o on o.id = a.owner_user_id
    left join app.users b on b.id = s.buyer_id and not s.is_anonymous and b.status = 'active'
    where s.channel = 'online' and s.state = 'completed' and i.removed_at is null and o.status = 'active'`);

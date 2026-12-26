import { MONEY_MOVES, MONEY_STATES, PAID_PLANS, SUBSCRIPTION_STATES } from '@app/domain';
import { type Column, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { sellerAccounts } from './accounts.ts';
import { appSchema } from './app-schema.ts';
import { moment, oneOf, standardColumns } from './columns.ts';
import { sales } from './deals.ts';

const currency = () =>
  text({ enum: ['USD'] })
    .notNull()
    .default('USD');
const isDollars = (name: string, column: Column) => check(name, sql`${column} = 'USD'`);

/**
 * Each time that money of a sale moves at the provider. All its ids there are in here and not on the sale, so
 * no list of sales can show one. Our own id begins the key that makes a repeated request count once.
 */
export const moneyMoves = appSchema.table(
  'money_moves',
  {
    ...standardColumns(),
    saleId: uuid()
      .notNull()
      .references(() => sales.id),
    kind: text({ enum: MONEY_MOVES }).notNull(),
    amountCents: integer().notNull(),
    currency: currency(),
    status: text({ enum: MONEY_STATES }).notNull().default('waiting'),
    /** The card of a charge. */
    paymentMethodRef: text(),
    /** The payment, refund, transfer or reversal at the provider. */
    providerRef: text().unique('money_moves_provider_ref_unique'),
    /** Goes up after a clear no, because the same key would give the same answer again. */
    attempt: integer().notNull().default(1),
    /** The word of the provider for the last no. */
    problem: text(),
  },
  (table) => [
    unique('money_moves_sale_id_kind_unique').on(table.saleId, table.kind),
    index('money_moves_open_index')
      .on(table.updatedAt)
      .where(sql`${table.status} in ('waiting', 'sending')`),
    oneOf('money_moves_kind_check', table.kind, MONEY_MOVES),
    oneOf('money_moves_status_check', table.status, MONEY_STATES),
    check('money_moves_amount_check', sql`${table.amountCents} > 0`),
    isDollars('money_moves_currency_check', table.currency),
    check('money_moves_attempt_check', sql`${table.attempt} > 0`),
    check(
      'money_moves_done_check',
      sql`${table.status} <> 'done' or ${table.providerRef} is not null`,
    ),
    check(
      'money_moves_payment_method_check',
      sql`(${table.kind} = 'charge') = (${table.paymentMethodRef} is not null)`,
    ),
  ],
);

/** A buyer has asked their bank for the money. Our own disputes are in "disputes". */
export const chargebacks = appSchema.table(
  'chargebacks',
  {
    ...standardColumns(),
    saleId: uuid()
      .notNull()
      .references(() => sales.id),
    providerRef: text().notNull().unique('chargebacks_provider_ref_unique'),
    /** "lost" is final. An open one stops the payout. */
    status: text({ enum: ['open', 'won', 'lost'] }).notNull(),
    /** false = the bank has the money already, and a refund of ours would be a second one. */
    isRefundable: boolean().notNull(),
    amountCents: integer().notNull(),
    currency: currency(),
    reason: text().notNull(),
    /** Until then a person has to answer at the provider. */
    respondBy: moment(),
  },
  (table) => [
    index('chargebacks_sale_id_index').on(table.saleId),
    index('chargebacks_open_index')
      .on(table.saleId)
      .where(sql`${table.status} = 'open'`),
    oneOf('chargebacks_status_check', table.status, ['open', 'won', 'lost']),
    check('chargebacks_amount_check', sql`${table.amountCents} >= 0`),
    isDollars('chargebacks_currency_check', table.currency),
  ],
);

/** One row for each time that a seller begins to buy a plan, written before the provider is asked. */
export const subscriptions = appSchema.table(
  'subscriptions',
  {
    ...standardColumns(),
    sellerId: uuid()
      .notNull()
      .references(() => sellerAccounts.id),
    plan: text({ enum: PAID_PLANS }).notNull(),
    /** For a month. */
    priceCents: integer().notNull(),
    currency: currency(),
    state: text({ enum: SUBSCRIPTION_STATES }).notNull().default('checkout'),
    checkoutExpiresAt: moment().notNull(),
    providerCheckoutId: text().unique('subscriptions_provider_checkout_id_unique'),
    providerSubscriptionId: text().unique('subscriptions_provider_subscription_id_unique'),
    /** What is paid for. */
    periodEndsAt: moment(),
    /** null = it goes on. */
    endsAt: moment(),
    pastDueSince: moment(),
  },
  (table) => [
    uniqueIndex('subscriptions_one_live')
      .on(table.sellerId)
      .where(sql`${table.state} <> 'ended'`),
    index('subscriptions_seller_id_index').on(table.sellerId),
    oneOf('subscriptions_plan_check', table.plan, PAID_PLANS),
    oneOf('subscriptions_state_check', table.state, SUBSCRIPTION_STATES),
    check('subscriptions_price_check', sql`${table.priceCents} > 0`),
    isDollars('subscriptions_currency_check', table.currency),
    check(
      'subscriptions_running_check',
      sql`${table.state} in ('checkout', 'ended')
        or (${table.providerSubscriptionId} is not null and ${table.periodEndsAt} is not null)`,
    ),
    check(
      'subscriptions_past_due_check',
      sql`(${table.state} = 'past_due') = (${table.pastDueSince} is not null)`,
    ),
  ],
);

const EVENT_SUBJECTS = [
  'payment',
  'refund',
  'transfer',
  'chargeback',
  'seller_account',
  'subscription',
] as const;

/** What the provider told us, each once. An event only says what to look at again. */
export const webhookEvents = appSchema.table(
  'webhook_events',
  {
    ...standardColumns(),
    provider: text({ enum: ['stripe'] }).notNull(),
    eventId: text().notNull(),
    type: text().notNull(),
    about: text({ enum: EVENT_SUBJECTS }).notNull(),
    objectRef: text().notNull(),
    processedAt: moment(),
  },
  (table) => [
    unique('webhook_events_once').on(table.provider, table.eventId),
    oneOf('webhook_events_provider_check', table.provider, ['stripe']),
    oneOf('webhook_events_about_check', table.about, EVENT_SUBJECTS),
  ],
);

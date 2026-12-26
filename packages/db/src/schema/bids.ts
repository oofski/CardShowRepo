import { BID_ENDED, BID_STATES, GRADERS } from '@app/domain';
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { users } from './accounts.ts';
import { appSchema } from './app-schema.ts';
import { cards, sealedProducts } from './catalog.ts';
import { moment, oneOf, standardColumns } from './columns.ts';

/**
 * A promise to buy any copy of a graded card or a sealed box. Its terms never change: a changed bid is a new
 * row, so no list can show that an anonymous bid and a later one with a name are the same.
 *
 * Whoever locks one takes no other lock after it, except of rows that they have made themselves.
 */
export const bids = appSchema.table(
  'bids',
  {
    ...standardColumns(),
    /** No answer to anyone but the bidder and an admin has it before the bid is accepted. */
    buyerId: uuid()
      .notNull()
      .references(() => users.id),
    // One of the two, always from the catalog for everyone.
    cardId: uuid().references(() => cards.id),
    sealedProductId: uuid().references(() => sealedProducts.id),
    /** With a card. The same words as on items, so a plain comparison finds what fits. */
    grader: text({ enum: GRADERS }),
    grade: text(),
    /** What it was when they bid. A checklist can write a card in its own way later. */
    title: text().notNull(),
    /** All that they pay: the seller pays for shipping (DEAL-4). */
    amountCents: integer().notNull(),
    currency: text({ enum: ['USD'] })
      .notNull()
      .default('USD'),
    /** For everyone but the seller who accepts it (DEAL-9). */
    isAnonymous: boolean().notNull(),
    /** The card at the payment provider that is charged. */
    paymentMethodRef: text().notNull(),
    /** It can still say open when the time is up: see isBidOpen. */
    status: text({ enum: BID_STATES }).notNull().default('open'),
    endedBecause: text({ enum: BID_ENDED }),
    /** The same terms again only move this, and replace the payment method. */
    expiresAt: moment().notNull(),
    /** Everyone sees the bids as they were at the last full hour: see isBidShown. */
    endedAt: moment(),
    /** When the sellers who have such a card were told. */
    toldAt: moment(),
  },
  (table) => [
    // They also find the open bids for a card and for a box.
    uniqueIndex('bids_one_open_for_card')
      .on(table.cardId, table.grader, table.grade, table.buyerId)
      .where(sql`${table.status} = 'open' and ${table.cardId} is not null`),
    uniqueIndex('bids_one_open_for_box')
      .on(table.sealedProductId, table.buyerId)
      .where(sql`${table.status} = 'open' and ${table.sealedProductId} is not null`),
    // For the foreign keys: what sellers typed in is deleted when nothing uses it.
    index('bids_card_id_index').on(table.cardId, table.expiresAt),
    index('bids_sealed_product_id_index').on(table.sealedProductId, table.expiresAt),
    index('bids_buyer_index').on(table.buyerId, table.createdAt, table.id),
    index('bids_due_index')
      .on(table.expiresAt)
      .where(sql`${table.status} = 'open'`),
    oneOf('bids_grader_check', table.grader, GRADERS),
    oneOf('bids_status_check', table.status, BID_STATES),
    oneOf('bids_ended_because_check', table.endedBecause, BID_ENDED),
    check('bids_amount_check', sql`${table.amountCents} > 0`),
    check('bids_currency_check', sql`${table.currency} = 'USD'`),
    check('bids_product_check', sql`num_nonnulls(${table.cardId}, ${table.sealedProductId}) = 1`),
    check(
      'bids_slab_check',
      sql`num_nonnulls(${table.grader}, ${table.grade}) = case when ${table.cardId} is null then 0 else 2 end`,
    ),
    check(
      'bids_ended_check',
      sql`(${table.status} in ('withdrawn', 'expired')) = (${table.endedBecause} is not null)
        and (${table.status} = 'open') = (${table.endedAt} is null)`,
    ),
  ],
);

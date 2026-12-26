import {
  DEAL_SIDES,
  DISPUTE_ANSWERS,
  DISPUTE_DECISIONS,
  DISPUTE_REASONS,
  DISPUTE_STATES,
  PHOTO_STATES,
} from '@app/domain';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { addresses, users } from './accounts.ts';
import { appSchema } from './app-schema.ts';
import { moment, oneOf, standardColumns } from './columns.ts';
import { sales } from './deals.ts';

const DIRECTIONS = ['to_buyer', 'to_seller'] as const;
const CARRIERS = ['usps', 'ups', 'fedex'] as const;
const DELIVERED_BY = ['receiver', 'deadline'] as const;

/** A parcel of a sale, or the one that comes back. The number is as private as the address. */
export const shipments = appSchema.table(
  'shipments',
  {
    ...standardColumns(),
    saleId: uuid()
      .notNull()
      .references(() => sales.id),
    direction: text({ enum: DIRECTIONS }).notNull(),
    carrier: text({ enum: CARRIERS }).notNull(),
    trackingNumber: text().notNull(),
    /** As the rule was when it was sent. */
    signatureRequired: boolean().notNull(),
    /** Of the first number, when someone corrects it. */
    shippedAt: moment().notNull(),
    deliveredAt: moment(),
    /** receiver: they said so. deadline: nobody said anything for so long that it counts as delivered. */
    deliveredBy: text({ enum: DELIVERED_BY }),
    /** null = the present one. */
    replacedAt: moment(),
  },
  (table) => [
    uniqueIndex('shipments_one_current')
      .on(table.saleId, table.direction)
      .where(sql`${table.replacedAt} is null`),
    oneOf('shipments_direction_check', table.direction, DIRECTIONS),
    oneOf('shipments_carrier_check', table.carrier, CARRIERS),
    oneOf('shipments_delivered_by_check', table.deliveredBy, DELIVERED_BY),
    check(
      'shipments_delivered_check',
      sql`(${table.deliveredAt} is null) = (${table.deliveredBy} is null)`,
    ),
  ],
);

/** What a buyer reports about a card (TRUST-3). Its deadline is dueAt of the sale. */
export const disputes = appSchema.table(
  'disputes',
  {
    ...standardColumns(),
    saleId: uuid()
      .notNull()
      .unique('disputes_one_per_sale')
      .references(() => sales.id),
    reason: text({ enum: DISPUTE_REASONS }).notNull(),
    /** As private as a message, like the two other notes. */
    note: text(),
    status: text({ enum: DISPUTE_STATES }).notNull(),
    answer: text({ enum: DISPUTE_ANSWERS }),
    answerNote: text(),
    /** Where the card has to go back to. Not null = a return was asked for, and there is only one. */
    returnToId: uuid().references(() => addresses.id),
    decision: text({ enum: DISPUTE_DECISIONS }),
    decidedBy: uuid().references(() => users.id),
    decisionNote: text(),
    closedAt: moment(),
  },
  (table) => [
    index('disputes_admin_index')
      .on(table.createdAt, table.id)
      .where(sql`${table.status} = 'admin'`),
    oneOf('disputes_reason_check', table.reason, DISPUTE_REASONS),
    oneOf('disputes_status_check', table.status, DISPUTE_STATES),
    oneOf('disputes_answer_check', table.answer, DISPUTE_ANSWERS),
    oneOf('disputes_decision_check', table.decision, DISPUTE_DECISIONS),
    check(
      'disputes_closed_check',
      sql`(${table.status} = 'closed') = (${table.closedAt} is not null)
        and (${table.status} = 'closed') = (${table.decision} is not null)`,
    ),
    check('disputes_note_check', sql`(${table.reason} = 'check') = (${table.note} is null)`),
    check(
      'disputes_return_check',
      sql`${table.status} not in ('return', 'returning') or ${table.returnToId} is not null`,
    ),
  ],
);

/** Photos for a dispute. They belong to the sale, because they are sent before it is opened. */
export const disputeEvidence = appSchema.table(
  'dispute_evidence',
  {
    ...standardColumns(),
    saleId: uuid()
      .notNull()
      .references(() => sales.id),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    side: text({ enum: DEAL_SIDES }).notNull(),
    status: text({ enum: PHOTO_STATES }).notNull().default('waiting'),
    problem: text(),
  },
  (table) => [
    index('dispute_evidence_sale_id_index').on(table.saleId, table.createdAt),
    index('dispute_evidence_unfinished_index')
      .on(table.updatedAt)
      .where(sql`${table.status} <> 'ready'`),
    oneOf('dispute_evidence_side_check', table.side, DEAL_SIDES),
    oneOf('dispute_evidence_status_check', table.status, PHOTO_STATES),
  ],
);

/** What one side says about the other after an online sale (TRUST-5). It cannot be changed. */
export const ratings = appSchema.table(
  'ratings',
  {
    ...standardColumns(),
    saleId: uuid()
      .notNull()
      .references(() => sales.id),
    /** Who rates. Everyone who works for the seller has one together. */
    side: text({ enum: DEAL_SIDES }).notNull(),
    raterId: uuid()
      .notNull()
      .references(() => users.id),
    /** The buyer, or the owner of the seller account. */
    rateeId: uuid()
      .notNull()
      .references(() => users.id),
    stars: smallint().notNull(),
    comment: text(),
    /** When both have rated, or the time to do it is over. */
    visibleAt: moment().notNull(),
    /** By an admin. */
    removedAt: moment(),
  },
  (table) => [
    unique('ratings_sale_id_side_unique').on(table.saleId, table.side),
    index('ratings_ratee_index')
      .on(table.rateeId, table.side, table.visibleAt, table.id)
      .where(sql`${table.removedAt} is null`),
    oneOf('ratings_side_check', table.side, DEAL_SIDES),
    check('ratings_stars_check', sql`${table.stars} between 1 and 5`),
    check('ratings_not_self_check', sql`${table.raterId} <> ${table.rateeId}`),
  ],
);

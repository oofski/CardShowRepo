import { GRANTED_PLANS, PAYOUT_NEEDS, PLANS } from '@app/domain';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { appSchema } from './app-schema.ts';
import { moment, oneOf, standardColumns } from './columns.ts';

export const users = appSchema.table(
  'users',
  {
    ...standardColumns(),
    /** The id of the same person in Supabase Auth. */
    id: uuid().primaryKey(),
    // Copies of what Supabase Auth holds, for messages and for the level. Not unique: a copy can be
    // out of date while someone else already uses the address.
    email: text(),
    emailConfirmedAt: moment(),
    phone: text(),
    phoneConfirmedAt: moment(),
    handle: text().notNull().unique(),
    displayName: text().notNull(),
    /** Follows from other columns. Only updateVerificationLevel() writes it. */
    verificationLevel: smallint().$type<0 | 1 | 2 | 3>().notNull().default(0),
    /** Set when an admin granted level 3. */
    trustedAt: moment(),
    isAdmin: boolean().notNull().default(false),
    /**
     * When somebody was taken off our team. Then their address gives them no rights any more, and only an admin lets them
     * in again. The database writes it by itself, see app.keep_admin_end().
     */
    adminRevokedAt: moment(),
    status: text({ enum: ['active', 'suspended'] })
      .notNull()
      .default('active'),
    /** When they confirmed to be of age, and the minimum age that they confirmed. */
    ageConfirmedAt: moment().notNull(),
    ageConfirmed: integer().notNull(),
    /**
     * The version of the terms that they have agreed to: the day from which it holds. null = none. The earlier ones
     * are in the history.
     */
    termsAgreed: text(),
    termsAgreedAt: moment(),
    /** Their customer at the payment provider, with the cards that they pay with. */
    providerCustomerId: text().unique('users_provider_customer_id_unique'),
    /** When they have signed out on all phones. A sign-in from before that does not count any more. */
    signedOutAt: moment(),
    /** Since when everybody can look at their collection. null = only they can. */
    collectionShownAt: moment(),
    /** Since when they take no offers for any card that is only shown there. null = they do. See allowsOffers(). */
    collectionOffersOffAt: moment(),
  },
  (table) => [
    // Few, and every search leaves out their items.
    index('users_suspended_index')
      .on(table.id)
      .where(sql`${table.status} = 'suspended'`),
    /** The collections that everybody can see, for the list of pages. */
    index('users_collection_index')
      .on(table.handle)
      .where(sql`${table.collectionShownAt} is not null`),
    /** Two handles that look the same, such as dallas_cards and da11as_cards. See app.handle_key(). */
    uniqueIndex('users_handle_key_index').on(sql`app.handle_key(${table.handle})`),
    check('users_handle_check', sql`${table.handle} ~ '^[a-z0-9_]{3,20}$'`),
    check('users_verification_level_check', sql`${table.verificationLevel} between 0 and 3`),
    check('users_status_check', sql`${table.status} in ('active', 'suspended')`),
  ],
);

export const sellerAccounts = appSchema.table(
  'seller_accounts',
  {
    ...standardColumns(),
    ownerUserId: uuid()
      .notNull()
      .unique('seller_accounts_one_per_owner')
      .references(() => users.id),
    /**
     * false = it only keeps the collection of somebody who sells nothing. Then it is in no list of sellers, and
     * nothing of it can be published. Once it is a shop it stays one, and createdAt is when it was opened as that.
     */
    isShop: boolean().notNull().default(true),
    /** Follows from grantedPlan and the subscription. Only updatePlan() writes it. */
    plan: text({ enum: PLANS }).notNull().default('free'),
    /** Given by an admin, without a payment. */
    grantedPlan: text({ enum: GRANTED_PLANS }),
    /** The seller's account at the payment provider, where their share goes. */
    providerAccountId: text().unique('seller_accounts_provider_account_id_unique'),
    /** Copied from the provider by syncPayouts(). */
    payoutsEnabled: boolean().notNull().default(false),
    /** What is in the way of payouts, or will be soon. */
    payoutsNeed: text({ enum: PAYOUT_NEEDS }),
    /** The customer at the provider that pays for the plan. Not the one with the cards of the owner. */
    billingCustomerId: text().unique('seller_accounts_billing_customer_id_unique'),
    /**
     * Goes up with each copy of what the provider says. Someone who reads there first and writes here later
     * writes only if nobody else did meanwhile, or an old answer could replace a newer one.
     */
    providerVersion: integer().notNull().default(0),
    providerCheckedAt: moment(),
  },
  (table) => [
    oneOf('seller_accounts_plan_check', table.plan, PLANS),
    oneOf('seller_accounts_granted_plan_check', table.grantedPlan, GRANTED_PLANS),
    oneOf('seller_accounts_payouts_need_check', table.payoutsNeed, PAYOUT_NEEDS),
  ],
);

/**
 * Where a buyer gets their cards, and a seller those that come back. A row never changes: a new address is a
 * new row, so a sale keeps its own. Postgres logs a row that a check refuses, so nothing here has a check on
 * its form.
 */
export const addresses = appSchema.table(
  'addresses',
  {
    ...standardColumns(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    name: text().notNull(),
    line1: text().notNull(),
    line2: text(),
    city: text().notNull(),
    /** The state. */
    region: text().notNull(),
    postalCode: text().notNull(),
    country: text({ enum: ['US'] })
      .notNull()
      .default('US'),
    /** null = the present one. */
    replacedAt: moment(),
  },
  (table) => [
    uniqueIndex('addresses_one_current')
      .on(table.userId)
      .where(sql`${table.replacedAt} is null`),
  ],
);

export const sellerMembers = appSchema.table(
  'seller_members',
  {
    ...standardColumns(),
    sellerId: uuid()
      .notNull()
      .references(() => sellerAccounts.id),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    role: text({ enum: ['owner', 'staff'] }).notNull(),
  },
  (table) => [
    unique('seller_members_seller_id_user_id_unique').on(table.sellerId, table.userId),
    uniqueIndex('seller_members_one_owner')
      .on(table.sellerId)
      .where(sql`${table.role} = 'owner'`),
    index('seller_members_user_id_index').on(table.userId),
    check('seller_members_role_check', sql`${table.role} in ('owner', 'staff')`),
  ],
);

/** Whoever has confirmed this email address can accept, from level 1. Pending = not accepted, revoked or expired. */
export const sellerInvites = appSchema.table(
  'seller_invites',
  {
    ...standardColumns(),
    sellerId: uuid()
      .notNull()
      .references(() => sellerAccounts.id),
    /** Lower case. */
    email: text().notNull(),
    expiresAt: moment().notNull(),
    acceptedAt: moment(),
    revokedAt: moment(),
  },
  (table) => [
    uniqueIndex('seller_invites_one_open')
      .on(table.sellerId, table.email)
      .where(sql`${table.acceptedAt} is null and ${table.revokedAt} is null`),
    index('seller_invites_email_index').on(table.email),
    check('seller_invites_email_check', sql`${table.email} = lower(${table.email})`),
  ],
);

/** Who changed what. Never put contact details, addresses or message texts in before and after. */
export const auditLog = appSchema.table(
  'audit_log',
  {
    ...standardColumns(),
    /** The moment of the entry. now() is when the transaction began, which can be in another order. */
    createdAt: moment()
      .notNull()
      .default(sql`clock_timestamp()`),
    /** null = the system. */
    actorId: uuid().references(() => users.id),
    action: text().notNull(),
    entity: text().notNull(),
    entityId: uuid().notNull(),
    before: jsonb().$type<Record<string, unknown>>(),
    after: jsonb().$type<Record<string, unknown>>(),
  },
  (table) => [index('audit_log_entity_index').on(table.entity, table.entityId)],
);

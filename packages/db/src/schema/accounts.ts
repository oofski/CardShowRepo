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
import { moment, standardColumns } from './columns.ts';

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
    status: text({ enum: ['active', 'suspended'] })
      .notNull()
      .default('active'),
    /** When they confirmed to be of age, and the minimum age that they confirmed. */
    ageConfirmedAt: moment().notNull(),
    ageConfirmed: integer().notNull(),
  },
  (table) => [
    // Few, and every search leaves out their items.
    index('users_suspended_index')
      .on(table.id)
      .where(sql`${table.status} = 'suspended'`),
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
    plan: text({ enum: ['free', 'seller', 'team', 'corporate'] })
      .notNull()
      .default('free'),
    /** The seller's account at the payment provider. */
    providerAccountId: text().unique('seller_accounts_provider_account_id_unique'),
    payoutsEnabled: boolean().notNull().default(false),
  },
  (table) => [
    check(
      'seller_accounts_plan_check',
      sql`${table.plan} in ('free', 'seller', 'team', 'corporate')`,
    ),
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

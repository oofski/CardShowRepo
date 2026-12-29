import {
  type Corners,
  GRADERS,
  PHOTO_KINDS,
  PHOTO_STATES,
  type PhotoChecks,
  SALE_STATES,
  type StudioSettings,
  VISIBILITIES,
} from '@app/domain';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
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
import { cards, sealedProducts } from './catalog.ts';
import { moment, oneOf, standardColumns } from './columns.ts';

export const items = appSchema.table(
  'items',
  {
    ...standardColumns(),
    sellerId: uuid()
      .notNull()
      .references(() => sellerAccounts.id),
    // One of the two. Neither, for a scanned slab whose card is not known yet.
    cardId: uuid().references(() => cards.id),
    sealedProductId: uuid().references(() => sealedProducts.id),
    /** 12/99, or /99 when only the size of the run is known. */
    serial: text(),
    grader: text({ enum: GRADERS }),
    // Either can be missing while the item is private: a scan has no grade, and many lists no number.
    certNumber: text(),
    grade: text(),
    /** null = "Ask me" (LIST-6). */
    priceCents: integer(),
    /** Only the owner of the seller account may see it (SELL-1, Q17). */
    costCents: integer(),
    currency: text({ enum: ['USD'] })
      .notNull()
      .default('USD'),
    visibility: text({ enum: VISIBILITIES }).notNull().default('private'),
    saleState: text({ enum: SALE_STATES }).notNull().default('available'),
    /** Sold online too, and not only at the booth. */
    ships: boolean().notNull().default(true),
    /**
     * Since when its owner has it in their collection. null = it is not in there. Everybody sees it there while they show
     * that, also when it is private: who can buy it is another question. See isInShownCollection().
     *
     * A time, because Postgres adds no column with a default to this table: app.listing_words() takes its rows.
     */
    inCollectionSince: moment(),
    /** Since when its owner takes no offers for it while it is only shown there. null = they do. See allowsOffers(). */
    collectionOffersOffAt: moment(),
    /** When it was published for the first time. The database sets it, and taking it down keeps it. */
    firstListedAt: moment(),
    /** An admin has taken it down. It is no state of the sale: a deal that runs goes on. */
    removedAt: moment(),
    /** Goes up with every change, so that nobody overwrites a change that they have not seen. */
    version: integer().notNull().default(1),
  },
  (table) => [
    index('items_seller_id_created_at_index').on(table.sellerId, table.createdAt, table.id),
    index('items_published_index')
      .on(table.sellerId)
      .where(sql`${table.visibility} <> 'private'`),
    index('items_collection_index')
      .on(table.sellerId, table.createdAt, table.id)
      .where(sql`${table.inCollectionSince} is not null`),
    index('items_card_id_index').on(table.cardId),
    index('items_sealed_product_id_index').on(table.sealedProductId),
    // Not unique: a certificate that appears twice is flagged, not blocked (TRUST-4).
    index('items_cert_index').on(table.grader, table.certNumber),
    oneOf('items_visibility_check', table.visibility, VISIBILITIES),
    oneOf('items_sale_state_check', table.saleState, SALE_STATES),
    // The second lock: whatever code forgets it, what was taken down is never public.
    check(
      'items_removed_check',
      sql`${table.removedAt} is null or ${table.visibility} = 'private'`,
    ),
    check('items_currency_check', sql`${table.currency} = 'USD'`),
    check('items_price_check', sql`${table.priceCents} >= 0 and ${table.costCents} >= 0`),
    check(
      'items_one_product_check',
      sql`num_nonnulls(${table.cardId}, ${table.sealedProductId}) <= 1`,
    ),
    oneOf('items_grader_check', table.grader, GRADERS),
    check('items_serial_check', sql`${table.serial} ~ '^(-?[0-9]{1,6})?/[0-9]{1,6}$'`),
    check(
      'items_slab_check',
      sql`${table.grader} is not null or num_nonnulls(${table.certNumber}, ${table.grade}) = 0`,
    ),
    check(
      'items_sealed_check',
      sql`${table.sealedProductId} is null or num_nonnulls(${table.grader}, ${table.serial}) = 0`,
    ),
    // An item without a card or a box is a scanned slab, and nobody else can see it.
    check(
      'items_unidentified_check',
      sql`num_nonnulls(${table.cardId}, ${table.sealedProductId}) = 1 or (${table.certNumber} is not null and ${table.visibility} = 'private')`,
    ),
    check(
      'items_incomplete_slab_check',
      sql`${table.grader} is null or ${table.grade} is not null or ${table.visibility} = 'private'`,
    ),
  ],
);

/** Each file that a seller has imported, so that sending it twice does not double the inventory. */
export const itemImports = appSchema.table(
  'item_imports',
  {
    ...standardColumns(),
    sellerId: uuid()
      .notNull()
      .references(() => sellerAccounts.id),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    /** SHA-256 of the file. */
    fileHash: text().notNull(),
    itemCount: integer().notNull(),
  },
  (table) => [index('item_imports_seller_id_file_hash_index').on(table.sellerId, table.fileHash)],
);

export const itemPhotos = appSchema.table(
  'item_photos',
  {
    ...standardColumns(),
    itemId: uuid()
      .notNull()
      .references(() => items.id, { onDelete: 'cascade' }),
    kind: text({ enum: PHOTO_KINDS }).notNull(),
    /** waiting = not uploaded yet. While a new picture is made from a photo, the last one still shows. */
    status: text({ enum: PHOTO_STATES }).notNull().default('waiting'),
    /** Why it was rejected. */
    problem: text(),
    /** Part of the file names, and higher for each new picture, so that no cache shows an old one. */
    rendering: integer().notNull().default(0),
    /** The corners of the slab in the original, as someone has set them. null = find them. */
    corners: jsonb().$type<Corners>(),
    /** How someone wants the studio picture. */
    settings: jsonb().$type<StudioSettings>(),
    /** What the worker noticed in the photo of a slab. */
    checks: jsonb().$type<PhotoChecks>(),
    /** The number that a person has compared with the label in this photo. */
    confirmedCert: text(),
    /** The type of the original. It is kept for slabs only, to make the picture again. */
    originalType: text(),
    /** All files of this photo together. */
    storedBytes: integer().notNull().default(0),
  },
  (table) => [
    index('item_photos_item_id_index').on(table.itemId),
    // Few at any moment. For how many a seller has under way.
    index('item_photos_open_index')
      .on(table.itemId)
      .where(sql`${table.status} in ('waiting', 'processing')`),
    uniqueIndex('item_photos_one_per_side')
      .on(table.itemId, table.kind)
      .where(sql`${table.kind} in ('front', 'back') and ${table.rendering} > 0`),
    oneOf('item_photos_kind_check', table.kind, PHOTO_KINDS),
    oneOf('item_photos_status_check', table.status, PHOTO_STATES),
  ],
);

/**
 * What graders say about certificates. Only of a grader that has allowed in writing that we save it
 * (graderAnswersKept in @app/config). PSA has not, so the table refuses its answers (question Q3).
 * A certificate without a row has not been checked.
 */
export const certLookups = appSchema.table(
  'cert_lookups',
  {
    ...standardColumns(),
    grader: text({ enum: GRADERS }).notNull(),
    certNumber: text().notNull(),
    /** inactive = the grader has withdrawn it, for example because the slab was stolen. */
    status: text({ enum: ['found', 'not_found', 'inactive'] }).notNull(),
    /** What is on the label, in the words of the grader. */
    record: jsonb().$type<Record<string, string | null>>(),
  },
  (table) => [
    unique('cert_lookups_grader_cert_number_unique').on(table.grader, table.certNumber),
    oneOf('cert_lookups_grader_check', table.grader, GRADERS),
    check('cert_lookups_no_psa', sql`${table.grader} <> 'PSA'`),
    oneOf('cert_lookups_status_check', table.status, ['found', 'not_found', 'inactive']),
  ],
);

/** Calls to a grader on one day (UTC), so that all workers together stay under its limit. */
export const graderCalls = appSchema.table(
  'grader_calls',
  {
    ...standardColumns(),
    grader: text({ enum: GRADERS }).notNull(),
    day: date().notNull(),
    count: integer().notNull(),
  },
  (table) => [unique('grader_calls_grader_day_unique').on(table.grader, table.day)],
);

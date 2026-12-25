import { GRADERS, SALE_STATES, VISIBILITIES } from '@app/domain';
import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, text, uuid } from 'drizzle-orm/pg-core';

import { sellerAccounts, users } from './accounts.ts';
import { appSchema } from './app-schema.ts';
import { cards, sealedProducts } from './catalog.ts';
import { oneOf, standardColumns } from './columns.ts';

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
    /** Goes up with every change, so that nobody overwrites a change that they have not seen. */
    version: integer().notNull().default(1),
  },
  (table) => [
    index('items_seller_id_created_at_index').on(table.sellerId, table.createdAt, table.id),
    index('items_published_index')
      .on(table.sellerId)
      .where(sql`${table.visibility} <> 'private'`),
    index('items_card_id_index').on(table.cardId),
    index('items_sealed_product_id_index').on(table.sealedProductId),
    // Not unique: a certificate that appears twice is flagged, not blocked (TRUST-4).
    index('items_cert_index').on(table.grader, table.certNumber),
    oneOf('items_visibility_check', table.visibility, VISIBILITIES),
    oneOf('items_sale_state_check', table.saleState, SALE_STATES),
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
      sql`${table.grader} is null or num_nonnulls(${table.certNumber}, ${table.grade}) = 2 or ${table.visibility} = 'private'`,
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

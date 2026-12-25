import { BOX_TYPES, SPORTS } from '@app/domain';
import { sql } from 'drizzle-orm';
import { check, index, text, uuid } from 'drizzle-orm/pg-core';

import { users } from './accounts.ts';
import { appSchema } from './app-schema.ts';
import { oneOf, standardColumns } from './columns.ts';

/** Where a record comes from: 'seller' when a seller typed it in, or the name of an imported list. */
const source = () => text().notNull();

const sport = () => text({ enum: SPORTS }).notNull();

/**
 * One row for each different card. What belongs to a single copy, such as its serial number or grade, is
 * on the item (CAT-3).
 */
export const cards = appSchema.table(
  'cards',
  {
    ...standardColumns(),
    /** Two spellings of one card have the same key: see cardIdentityKey() in packages/domain. */
    identityKey: text().notNull().unique('cards_identity_key_unique'),
    sport: sport(),
    brand: text().notNull(),
    /** 2023, or 2023-24 for a season. */
    year: text().notNull(),
    setName: text().notNull(),
    /** Empty = the base set. */
    insertName: text().notNull(),
    /** Empty = the card has none. */
    cardNumber: text().notNull(),
    variation: text().notNull(),
    parallel: text().notNull(),
    player: text().notNull(),
    /** The code in small print on the back of Topps cards. A hint for variations, never a key (CAT-4). */
    makerCode: text(),
    source: source(),
    /** null = an import by an admin. */
    createdBy: uuid().references(() => users.id),
  },
  (table) => [
    oneOf('cards_sport_check', table.sport, SPORTS),
    check('cards_year_check', sql`${table.year} ~ '^[12][0-9]{3}(-[0-9]{2})?$'`),
    check('cards_maker_code_check', sql`${table.makerCode} ~ '^CMP[0-9]{6}$'`),
    index('cards_maker_code_index').on(table.makerCode),
  ],
);

/** A sealed box, pack or case. */
export const sealedProducts = appSchema.table(
  'sealed_products',
  {
    ...standardColumns(),
    /** 14 digits, with zeros in front (CAT-5). null = an old box without a barcode. */
    upc: text().unique('sealed_products_upc_unique'),
    sport: sport(),
    brand: text().notNull(),
    year: text().notNull(),
    name: text().notNull(),
    boxType: text({ enum: BOX_TYPES }).notNull(),
    source: source(),
    createdBy: uuid().references(() => users.id),
  },
  (table) => [
    check('sealed_products_upc_check', sql`${table.upc} ~ '^[0-9]{14}$'`),
    oneOf('sealed_products_sport_check', table.sport, SPORTS),
    check('sealed_products_year_check', sql`${table.year} ~ '^[12][0-9]{3}(-[0-9]{2})?$'`),
    oneOf('sealed_products_box_type_check', table.boxType, BOX_TYPES),
  ],
);

import { BOX_TYPES, SPORTS } from '@app/domain';
import { sql } from 'drizzle-orm';
import { boolean, check, index, smallint, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { sellerAccounts, users } from './accounts.ts';
import { appSchema } from './app-schema.ts';
import { oneOf, standardColumns } from './columns.ts';

/** Where a record comes from: 'seller' when a seller typed it in, or the name of an imported list. */
const source = () => text().notNull();

/**
 * Whose it is while nobody else may know about it: what a seller typed in for a private item. null = in
 * the catalog for everyone. It gets there from an imported list, or with the first item that is published.
 */
const hiddenFor = () => uuid().references(() => sellerAccounts.id);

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
    identityKey: text().notNull(),
    sellerId: hiddenFor(),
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
    // As the maker or its list says. null = nobody has said. Not part of the identity.
    /** Signed by hand: on the card, on a sticker or as a cut. Not a printed signature. */
    isAutograph: boolean(),
    isRookie: boolean(),
    /** What a search finds it by, as cardWords() in packages/domain gives them. The two facts are not in it. */
    searchWords: text().array().notNull(),
    /** As countExtraWords() gives it. The fewest come first in a search. */
    extraWords: smallint().notNull(),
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
    // What sellers typed in, for an admin to look at.
    index('cards_typed_index')
      .on(table.createdAt, table.id)
      .where(sql`${table.sellerId} is null and ${table.source} = 'seller'`),
    index('cards_search_index').using(
      'gin',
      sql`app.card_words(${table.searchWords}, ${table.isAutograph}, ${table.isRookie})`,
    ),
    uniqueIndex('cards_one_for_everyone')
      .on(table.identityKey)
      .where(sql`${table.sellerId} is null`),
    uniqueIndex('cards_one_per_seller')
      .on(table.sellerId, table.identityKey)
      .where(sql`${table.sellerId} is not null`),
  ],
);

/** A sealed box, pack or case. */
export const sealedProducts = appSchema.table(
  'sealed_products',
  {
    ...standardColumns(),
    /** 14 digits, with zeros in front (CAT-5). null = an old box without a barcode. */
    upc: text(),
    sellerId: hiddenFor(),
    sport: sport(),
    brand: text().notNull(),
    year: text().notNull(),
    name: text().notNull(),
    boxType: text({ enum: BOX_TYPES }).notNull(),
    /** As boxWords() gives them. */
    searchWords: text().array().notNull(),
    source: source(),
    createdBy: uuid().references(() => users.id),
  },
  (table) => [
    uniqueIndex('sealed_products_one_for_everyone')
      .on(table.upc)
      .where(sql`${table.sellerId} is null`),
    uniqueIndex('sealed_products_one_per_seller')
      .on(table.sellerId, table.upc)
      .where(sql`${table.sellerId} is not null`),
    check('sealed_products_upc_check', sql`${table.upc} ~ '^[0-9]{14}$'`),
    oneOf('sealed_products_sport_check', table.sport, SPORTS),
    check('sealed_products_year_check', sql`${table.year} ~ '^[12][0-9]{3}(-[0-9]{2})?$'`),
    oneOf('sealed_products_box_type_check', table.boxType, BOX_TYPES),
  ],
);

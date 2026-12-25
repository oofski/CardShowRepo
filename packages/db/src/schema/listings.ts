import { sql } from 'drizzle-orm';
import { customType, index, integer, smallint, uuid } from 'drizzle-orm/pg-core';

import { appSchema } from './app-schema.ts';
import { moment } from './columns.ts';
import { items } from './inventory.ts';

const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

/**
 * Every item that is published and not sold, with what a search needs. Triggers in the migration keep it
 * right, and nothing else writes it. A private item is never in here.
 *
 * Two things are not copied, so a search has to check them: whether the seller is suspended, and which show
 * is the next one of the seller (see publicBooths).
 */
export const listings = appSchema.table(
  'listings',
  {
    itemId: uuid()
      .primaryKey()
      .references(() => items.id, { onDelete: 'cascade' }),
    sellerId: uuid().notNull(),
    /**
     * The words of the card or box and of this copy, and tags for the filters. A tag begins with =, which
     * no word can contain: =baseball, =live, =ships, =priced and =s with the seller.
     */
    words: tsvector().notNull(),
    extraWords: smallint().notNull(),
    /** The first year of a season. */
    year: smallint().notNull(),
    /** null = "Ask me", and always for a teaser: a filter or an order would give its price away. */
    priceCents: integer(),
    listedAt: moment().notNull(),
    /** listedAt, and some days more for what someone can buy now. So the order never changes by itself. */
    recommendedAt: moment().notNull(),
  },
  (table) => [
    // Without fastupdate, because it makes every search after a change slower.
    index('listings_words_index').using('gin', table.words).with({ fastupdate: false }),
    index('listings_seller_id_index').on(table.sellerId),
    index('listings_year_index').on(table.year),
    // The highest come first, so these are read backwards.
    index('listings_recommended_index').on(table.recommendedAt, table.itemId),
    index('listings_newest_index').on(table.listedAt, table.itemId),
    // Items without a price come last in both directions.
    index('listings_price_low_index').on(
      sql`coalesce(${table.priceCents}, 2147483647)`,
      table.itemId,
    ),
    index('listings_price_high_index').on(sql`coalesce(${table.priceCents}, -1)`, table.itemId),
  ],
);

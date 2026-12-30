import { uuid } from 'drizzle-orm/pg-core';

import { users } from './accounts.ts';
import { appSchema } from './app-schema.ts';
import { standardColumns } from './columns.ts';

const { createdAt, updatedAt } = standardColumns();

/**
 * Which test buyer and which test seller an admin has (D73). Only the real database has rows here. The two are people of
 * the test world, which is another database, so nothing can point to them.
 */
export const testPairs = appSchema.table('test_pairs', {
  adminUserId: uuid()
    .primaryKey()
    .references(() => users.id),
  buyerId: uuid().notNull().unique('test_pairs_buyer_id_unique'),
  sellerId: uuid().notNull().unique('test_pairs_seller_id_unique'),
  createdAt,
  updatedAt,
});

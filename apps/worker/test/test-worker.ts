import { randomUUID } from 'node:crypto';

import {
  cards,
  createDatabase,
  createPool,
  type Database,
  items,
  sellerAccounts,
  users,
} from '@app/db';
import { createTestDatabase, type TestDatabase } from '@app/db/testing';
import type { Pool } from 'pg';

export interface TestInventory {
  database: TestDatabase;
  pool: Pool;
  db: Database;
  /** A slab, unless the values say otherwise. */
  addItem: (values?: Partial<typeof items.$inferInsert>) => Promise<string>;
  close: () => Promise<void>;
}

/** A database with one seller, for the jobs that work on an inventory. */
export async function startTestInventory(databaseServerUrl: string): Promise<TestInventory> {
  const database = await createTestDatabase(databaseServerUrl);
  const pool = createPool(database.config, {
    applicationName: 'test',
    onConnectionError: () => {},
  });
  const db = createDatabase(pool);
  const [ownerUserId, sellerId, cardId] = [randomUUID(), randomUUID(), randomUUID()];
  await db.insert(users).values({
    id: ownerUserId,
    handle: 'seller',
    displayName: 'Seller',
    ageConfirmed: 18,
    ageConfirmedAt: new Date(),
  });
  await db.insert(sellerAccounts).values({ id: sellerId, ownerUserId });
  await db.insert(cards).values({
    id: cardId,
    identityKey: 'test',
    sport: 'golf',
    brand: 'Upper Deck',
    year: '2001',
    setName: 'Golf',
    insertName: '',
    cardNumber: '1',
    variation: '',
    parallel: '',
    player: 'Tiger Woods',
    searchWords: ['tiger', 'woods'],
    extraWords: 0,
    source: 'test',
  });
  return {
    database,
    pool,
    db,
    addItem: async (values) => {
      const id = randomUUID();
      await db.insert(items).values({ id, sellerId, cardId, grader: 'PSA', grade: '9', ...values });
      return id;
    },
    close: async () => {
      await pool.end();
      await database.drop();
    },
  };
}

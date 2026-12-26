import { fileURLToPath } from 'node:url';

import type { DatabaseConfig } from '@app/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client } from 'pg';

import { applyGrants } from './grants.ts';
import { migrateQueues } from './queue.ts';

const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url));

/** Any constant works, as long as every process that migrates uses the same one. */
const MIGRATION_LOCK = '7203941886120431';

/**
 * Brings a database up to date: our tables, then the job queues. Safe to run twice at the same time.
 * drizzle takes no lock of its own.
 */
export async function runMigrations(database: Pick<DatabaseConfig, 'url' | 'tls'>): Promise<void> {
  // One dedicated connection: the lock belongs to a session, so it cannot go through a pool.
  const client = new Client({
    connectionString: database.url,
    ssl: database.tls,
    application_name: 'migrate',
    connectionTimeoutMillis: 10_000,
  });
  let connectionError: Error | undefined;
  client.on('error', (error) => {
    connectionError = error; // without a listener this would end the process
  });
  await client.connect();
  try {
    await client.query(`set statement_timeout = '10min'`);
    await client.query(`set lock_timeout = '2min'`);
    await client.query('select pg_advisory_lock($1::bigint)', [MIGRATION_LOCK]);
    // Short from here on: a migration that waits for a table lock blocks every later query on that table.
    await client.query(`set lock_timeout = '5s'`);
    await migrate(drizzle(client), { migrationsFolder });
    await migrateQueues(client);
    await applyGrants(client);
    if (connectionError !== undefined) throw connectionError;
  } finally {
    await client.end(); // releases the lock
  }
}

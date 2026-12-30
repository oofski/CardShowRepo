import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { DatabaseConfig } from '@app/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client, DatabaseError, escapeIdentifier } from 'pg';

import { applyGrants } from './grants.ts';
import { type Queryable, refuseOtherDatabase } from './pool.ts';
import { migrateQueues } from './queue.ts';

const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url));

/** Any constant works, as long as every process that migrates uses the same one. */
const MIGRATION_LOCK = '7203941886120431';

/**
 * Brings a database up to date: our tables, then the job queues. Safe to run twice at the same time.
 * drizzle takes no lock of its own.
 */
export async function runMigrations(
  database: Pick<DatabaseConfig, 'url' | 'tls' | 'mustBe'>,
): Promise<void> {
  // One dedicated connection: the lock belongs to a session, so it cannot go through a pool.
  const client = openClient(database);
  let connectionError: Error | undefined;
  client.on('error', (error) => {
    connectionError = error; // without a listener this would end the process
  });
  await client.connect();
  try {
    await refuseOtherDatabase(client, database);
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

const openClient = ({ url, tls }: Pick<DatabaseConfig, 'url' | 'tls'>) =>
  new Client({
    connectionString: url,
    ssl: tls,
    application_name: 'migrate',
    connectionTimeoutMillis: 10_000,
  });

/** It is there, or somebody else has made it at the same moment. */
const IS_THERE = new Set(['42P04', '23505']);

/** Makes an empty database next to this one, unless it is there. Its owner is whoever is signed in here. */
export async function makeDatabase(
  next: Pick<DatabaseConfig, 'url' | 'tls'>,
  name: string,
): Promise<void> {
  const client = openClient(next);
  client.on('error', () => {}); // the query says it too
  await client.connect();
  try {
    const found = await client.query('select from pg_database where datname = $1', [name]);
    // Not in a transaction, and not from template1, in which a host can have put something.
    if (found.rowCount === 0) {
      await client.query(`create database ${escapeIdentifier(name)} template template0`);
    }
  } catch (error) {
    if (!(error instanceof DatabaseError && IS_THERE.has(error.code ?? ''))) throw error;
  } finally {
    await client.end();
  }
}

/** No migration has run at all, or none since the tables were restored from a backup without their rights. */
const NOT_MIGRATED = new Set(['42P01', '42501']);

/**
 * Whether the database has every migration of this code. It can have newer ones too, after a rollback. Asks until
 * it is true, and never again. Throws when the database does not answer.
 */
export function createSchemaCheck(pool: Queryable): () => Promise<boolean> {
  let isThere = false;
  return async () => {
    if (isThere) return true;
    const file = await readFile(join(migrationsFolder, 'meta/_journal.json'), 'utf8');
    const { entries } = JSON.parse(file) as { entries: { when: number }[] };
    try {
      const { rows } = await pool.query({
        text: 'select from drizzle.__drizzle_migrations where created_at >= $1 limit 1',
        values: [entries.at(-1)?.when],
      });
      isThere = rows.length > 0;
    } catch (error) {
      if (!(error instanceof DatabaseError && NOT_MIGRATED.has(error.code ?? ''))) throw error;
    }
    return isThere;
  };
}

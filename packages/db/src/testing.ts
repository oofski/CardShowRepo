import { randomBytes } from 'node:crypto';

import type { DatabaseConfig } from '@app/config';
import { Client } from 'pg';
import { PgBoss } from 'pg-boss';

import { CREATE_SERVICE_ROLE } from './grants.ts';
import { runMigrations } from './migrate.ts';
import type { JobPayloads, QueueName } from './queue.ts';

export { findWrongListings } from './testing/listings.ts';
export { addSampleData, type SampleSize } from './testing/sample-data.ts';

export interface TestDatabase {
  /** As the API and the worker sign in: as app_service, with its few rights. */
  config: DatabaseConfig;
  /** The owner of the tables, for migrations and for what only a person may do. */
  owner: DatabaseConfig;
  /** Runs statements as the owner, outside the pool under test. */
  query: (sql: string, values?: unknown[]) => Promise<Record<string, unknown>[]>;
  drop: () => Promise<void>;
}

async function runOnce(
  url: string,
  sql: string,
  values: unknown[] = [],
): Promise<Record<string, unknown>[]> {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await client.connect();
  try {
    const result = await client.query<Record<string, unknown>>(sql, values);
    return result.rows;
  } finally {
    await client.end();
  }
}

/** Throws when the server cannot be reached. */
export async function checkTestServer(serverUrl: string): Promise<void> {
  await runOnce(serverUrl, 'select 1');
}

/** An empty database of its own. serverUrl must belong to a user that may create databases. */
export async function createEmptyTestDatabase(serverUrl: string): Promise<TestDatabase> {
  // CREATE DATABASE takes no parameters. The name is hex digits only, so it needs no quoting.
  const name = `test_${randomBytes(8).toString('hex')}`;
  await runOnce(serverUrl, CREATE_SERVICE_ROLE);
  await runOnce(serverUrl, `create database ${name}`);
  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  // app_service gets no password here: on a server of ours it would be one that everybody can read. So the owner
  // signs in and is app_service from the first moment on, which Postgres only allows an administrator.
  const service = new URL(url);
  service.searchParams.set('options', '-c role=app_service');
  return {
    config: { url: service.href, tls: false, poolMax: 5 },
    owner: { url: url.href, tls: false, poolMax: 5 },
    query: (sql, values) => runOnce(url.href, sql, values),
    drop: async () => {
      await runOnce(serverUrl, `drop database if exists ${name} with (force)`);
    },
  };
}

/** A migrated database of its own for one test file, so files can run at the same time. */
export async function createTestDatabase(serverUrl: string): Promise<TestDatabase> {
  const database = await createEmptyTestDatabase(serverUrl);
  try {
    await runMigrations(database.owner);
  } catch (error) {
    await database.drop();
    throw error;
  }
  return database;
}

/** Puts a job in a queue and returns its id. */
export async function sendTestJob<N extends QueueName>(
  database: TestDatabase,
  queue: N,
  payload: JobPayloads[N],
): Promise<string> {
  const boss = new PgBoss({
    connectionString: database.config.url,
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
  });
  await boss.start();
  try {
    const id = await boss.send(queue, payload);
    if (id === null) throw new Error('The job was not accepted.');
    return id;
  } finally {
    await boss.stop({ graceful: false });
  }
}

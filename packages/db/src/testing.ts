import { randomBytes } from 'node:crypto';

import type { DatabaseConfig } from '@app/config';
import { Client } from 'pg';
import { PgBoss } from 'pg-boss';

import { CREATE_SERVICE_ROLE } from './grants.ts';
import { runMigrations } from './migrate.ts';
import type { JobPayloads, QueueName } from './queue.ts';

export { findWrongListings } from './testing/listings.ts';
export {
  addMarketData,
  type MarketSize,
  SMALL_MARKET,
  WEEKEND_MARKET,
} from './testing/market-data.ts';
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

/**
 * An empty database of its own, or a copy of another one that nobody is connected to. serverUrl must belong to a user
 * that may create databases.
 */
export async function createEmptyTestDatabase(
  serverUrl: string,
  template = 'template1',
): Promise<TestDatabase> {
  // CREATE DATABASE takes no parameters. The name is hex digits only, so it needs no quoting.
  const name = `test_${randomBytes(8).toString('hex')}`;
  await runOnce(serverUrl, CREATE_SERVICE_ROLE);
  await runOnce(serverUrl, `create database ${name} template ${template}`);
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

async function withBoss<T>(
  { config }: TestDatabase,
  work: (boss: PgBoss) => Promise<T>,
): Promise<T> {
  const boss = new PgBoss({
    connectionString: config.url,
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
    monitorIntervalSeconds: 1,
  });
  await boss.start();
  try {
    return await work(boss);
  } finally {
    await boss.stop({ graceful: false });
  }
}

/** Puts a job in a queue and returns its id. */
export const sendTestJob = <N extends QueueName>(
  database: TestDatabase,
  queue: N,
  payload: JobPayloads[N],
): Promise<string> =>
  withBoss(database, async (boss) => {
    const id = await boss.send(queue, payload);
    if (id === null) throw new Error('The job was not accepted.');
    return id;
  });

/** What each worker does once a minute: gives the jobs whose time is over to somebody else. */
export const takeBackTestJobs = (database: TestDatabase, queue: QueueName): Promise<void> =>
  withBoss(database, (boss) => boss.supervise(queue));

const UUID = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/gi;
/**
 * Which of these a text has, for a test that nothing private gets out. A number only counts where it stands alone: any
 * few digits come up in a random id or in a time now and then, and then the test would fail by chance.
 */
export function findSecrets(text: string, secrets: readonly string[]): string[] {
  const withoutIds = text.replaceAll(UUID, 'an id');
  return secrets.filter((secret) =>
    /^\d+$/.test(secret)
      ? new RegExp(`(?<!\\w)${secret}(?!\\w)`).test(withoutIds)
      : text.includes(secret),
  );
}

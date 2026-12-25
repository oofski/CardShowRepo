import type { DatabaseConfig } from '@app/config';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type QueryConfig } from 'pg';

import * as schema from './schema/index.ts';

/** The same casing as in drizzle.config.ts: ownerUserId in code is owner_user_id in the database. */
const drizzleOptions = { schema, casing: 'snake_case' } as const;

export type Database = NodePgDatabase<typeof schema>;
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface PoolOptions {
  applicationName: string;
  /** Receives a code only: the message of a Postgres error can quote row values. */
  onConnectionError: (code: string) => void;
}

const STATEMENT_TIMEOUT_MS = 15_000;
const IDLE_IN_TRANSACTION_TIMEOUT_MS = 30_000;

export function createPool(database: DatabaseConfig, options: PoolOptions): Pool {
  const pool = new Pool({
    connectionString: database.url,
    ssl: database.tls,
    application_name: options.applicationName,
    max: database.poolMax,
    // Covers opening a connection and waiting for a free one. pg's default is to wait forever.
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    maxLifetimeSeconds: 30 * 60,
    keepAlive: true,
    // The client-side limit, for when the server is gone. Longer than statement_timeout, so that a
    // live server cancels the query first.
    query_timeout: STATEMENT_TIMEOUT_MS + 5_000,
    // No JIT, because it compiles for longer than our queries run: up to five times slower in a search.
    // With a query and not as startup parameters: Supabase's pooler drops those without an error.
    // oxlint-disable-next-line typescript/no-misused-promises -- pg awaits this, @types/pg says void
    onConnect: async (client) => {
      await client.query(
        `select set_config('statement_timeout', $1, false),
                set_config('idle_in_transaction_session_timeout', $2, false),
                set_config('jit', 'off', false)`,
        [String(STATEMENT_TIMEOUT_MS), String(IDLE_IN_TRANSACTION_TIMEOUT_MS)],
      );
    },
  });

  // Without both listeners a lost connection ends the process. The pool takes its own listener off a
  // client while the client is in use, so the second one covers a loss in the middle of a transaction.
  const report = (error: Error & { code?: string }): void => {
    options.onConnectionError(error.code ?? 'CONNECTION_LOST');
  };
  pool.on('error', report);
  pool.on('connect', (client) => client.on('error', report));
  return pool;
}

export function createDatabase(pool: Pool): Database {
  return drizzle(pool, drizzleOptions);
}

/**
 * Use this and not `database.transaction()`: drizzle-orm 0.45 never returns the connection to the pool
 * when BEGIN fails, so a short outage would use up the pool for good.
 */
export async function withTransaction<T>(
  pool: Pool,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let began = false;
  try {
    return await drizzle(client, drizzleOptions).transaction((tx) => {
      began = true;
      return work(tx);
    });
  } finally {
    // Keep the connection only when the server has confirmed that no transaction is open on it.
    const reusable = began && client.getTransactionStatus() === 'I';
    client.release(!reusable);
  }
}

/** The check never throws and never takes longer than timeoutMs. It uses one connection at most. */
export function createReadinessCheck(pool: Pool, timeoutMs = 2_000): () => Promise<boolean> {
  // pg supports query_timeout per query, but @types/pg does not list it.
  const probe: QueryConfig & { query_timeout: number } = {
    text: 'select 1',
    query_timeout: timeoutMs,
  };
  let running: Promise<boolean> | undefined;

  return async () => {
    running ??= pool
      .query(probe)
      .then(
        () => true,
        () => false,
      )
      .finally(() => {
        running = undefined;
      });
    const { promise: deadline, resolve } = Promise.withResolvers<boolean>();
    const timer = setTimeout(resolve, timeoutMs, false);
    try {
      return await Promise.race([running, deadline]);
    } finally {
      clearTimeout(timer);
    }
  };
}

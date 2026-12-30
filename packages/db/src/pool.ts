import type { DatabaseConfig } from '@app/config';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import {
  type ClientBase,
  DatabaseError,
  Pool,
  type QueryConfig,
  type QueryResult,
  type QueryResultRow,
} from 'pg';

import * as schema from './schema/index.ts';

/** The same casing as in drizzle.config.ts: ownerUserId in code is owner_user_id in the database. */
const drizzleOptions = { schema, casing: 'snake_case' } as const;

export type Database = NodePgDatabase<typeof schema>;
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface PoolOptions {
  applicationName: string;
  /** Receives a code only: the message of a Postgres error can quote row values. */
  onConnectionError: (code: string) => void;
  /**
   * How long one lock can take. Only for tests in which dozens of requests line up for one row, one after the other: on a
   * busy computer that takes longer than anybody waits in the app.
   */
  lockTimeoutMs?: number;
  /** When a connection that nobody uses is closed. Short where others need it more. */
  idleTimeoutMs?: number;
}

const STATEMENT_TIMEOUT_MS = 15_000;
const IDLE_IN_TRANSACTION_TIMEOUT_MS = 30_000;
/**
 * Shorter than the wait for a free connection. Otherwise ten people who want the same item hold every connection
 * until all the others have given up.
 */
const LOCK_TIMEOUT_MS = 4_000;

/** We are in another database than the settings say. Nothing was asked there. */
class WrongDatabaseError extends Error {
  constructor() {
    super('This is another database than TESTING_DATABASE says');
    this.name = 'WrongDatabaseError';
  }
}

/** Asks a new connection where it is, before anything else. See DatabaseConfig. */
export async function refuseOtherDatabase(
  client: Pick<ClientBase, 'query'>,
  { mustBe }: Pick<DatabaseConfig, 'mustBe'>,
): Promise<void> {
  if (mustBe === undefined) return;
  const { rows } = await client.query<{ name: string }>('select current_database() as name');
  if (rows[0]?.name !== mustBe) throw new WrongDatabaseError();
}

export function createPool(database: DatabaseConfig, options: PoolOptions): Pool {
  const { lockTimeoutMs = LOCK_TIMEOUT_MS, idleTimeoutMs = 30_000 } = options;
  const pool = new Pool({
    connectionString: database.url,
    ssl: database.tls,
    application_name: options.applicationName,
    max: database.poolMax,
    // Covers opening a connection and waiting for a free one. pg's default is to wait forever.
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: idleTimeoutMs,
    maxLifetimeSeconds: 30 * 60,
    keepAlive: true,
    // The client-side limit, for when the server is gone. Longer than statement_timeout, so that a
    // live server cancels the query first.
    query_timeout: STATEMENT_TIMEOUT_MS + 5_000,
    // No JIT, because it compiles for longer than our queries run: up to five times slower in a search. No parallel
    // workers either: they would take the processors from everyone else for a query that is short anyway.
    // With a query and not as startup parameters: Supabase's pooler drops those without an error.
    // oxlint-disable-next-line typescript/no-misused-promises -- pg awaits this, @types/pg says void
    onConnect: async (client) => {
      await refuseOtherDatabase(client, database);
      await client.query(
        `select set_config('statement_timeout', $1, false),
                set_config('idle_in_transaction_session_timeout', $2, false),
                set_config('lock_timeout', $3, false),
                set_config('max_parallel_workers_per_gather', '0', false),
                set_config('jit', 'off', false)`,
        [STATEMENT_TIMEOUT_MS, IDLE_IN_TRANSACTION_TIMEOUT_MS, lockTimeoutMs].map(String),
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

/** A pool, or what stands for one. */
export interface Queryable {
  query: <Row extends QueryResultRow>(query: QueryConfig) => Promise<QueryResult<Row>>;
}

/**
 * Asks over `own`. When the server has no connection left for it, over those of `shared`: they still work, so the
 * database is not away.
 */
export function withReserve(own: Pool, shared: Pool): Queryable {
  return {
    query: async (query) => {
      try {
        return await own.query(query);
      } catch (error) {
        if (!hasNoConnectionLeft(error)) throw error;
        return shared.query(query);
      }
    },
  };
}

/** The check never throws and never takes longer than timeoutMs. It uses one connection at most. */
export function createReadinessCheck(pool: Queryable, timeoutMs = 2_000): () => Promise<boolean> {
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

/** 08: connection. 53: out of connections, memory or disk. 57P: shutting down, or starting. */
const BUSY_CLASSES = /^(?:08|53|57P)/;
/**
 * Waited too long for a lock or a statement, collided with another transaction, or was idle in one for too long. And
 * 25006: Supabase makes a database read-only while its disk is nearly full.
 */
const BUSY_CODES = new Set(['55P03', '57014', '40P01', '40001', '25P03', '25006']);
const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EAI_AGAIN',
]);
/** The pooler of Supabase says it with the code of a fault inside Postgres (XX000). */
const POOLER_IS_FULL = /^\(EMAXCONNSESSION\)/;
const hasNoConnectionLeft = (error: unknown): boolean =>
  error instanceof DatabaseError && (error.code === '53300' || POOLER_IS_FULL.test(error.message));
/** What pg and pg-pool say without a code. A test makes each of them, so an update that says it differently fails. */
const BUSY_MESSAGES =
  /^(?:Connection terminated|timeout exceeded when trying to connect|Query read timeout|Client has encountered a connection error)/;

/** Whether the same request can work in a moment: the database is away or too busy, or somebody holds the row. */
export function isDatabaseBusy(error: unknown): boolean {
  if (error instanceof DrizzleQueryError) return isDatabaseBusy(error.cause);
  if (error instanceof DatabaseError) {
    const { code = '', message } = error;
    return BUSY_CLASSES.test(code) || BUSY_CODES.has(code) || POOLER_IS_FULL.test(message);
  }
  if (!(error instanceof Error)) return false;
  const code: unknown = Reflect.get(error, 'code');
  return (typeof code === 'string' && NETWORK_CODES.has(code)) || BUSY_MESSAGES.test(error.message);
}

/**
 * The database, its tables or a column of them are not there, or the user has no rights or no password for them. And
 * 55000: somebody has closed the database, for example to work on it.
 */
const MISSING_CODES = new Set([
  '3D000',
  '3F000',
  '42P01',
  '42703',
  '42501',
  '28000',
  '28P01',
  '55000',
]);

/**
 * Whether nobody can use this database before a person has done something: made it, opened it, run the migration or
 * corrected a setting. In the test world that is no fault of a request (D73).
 */
export function isDatabaseMissing(error: unknown): boolean {
  if (error instanceof DrizzleQueryError) return isDatabaseMissing(error.cause);
  return (
    error instanceof WrongDatabaseError ||
    (error instanceof DatabaseError && MISSING_CODES.has(error.code ?? ''))
  );
}

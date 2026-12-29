import type { Queryable } from '@app/db';
import type { FastifyBaseLogger } from 'fastify';
import type { QueryConfig } from 'pg';
import { z } from 'zod';

export const statusSchema = z.object({
  database: z
    .enum(['ok', 'read_only', 'down'])
    .describe('read_only = its disk is nearly full. People can look, and nobody can save anything'),
  worker: z.enum(['ok', 'late']).describe('late = it has done nothing for five minutes'),
  jobs: z.enum(['ok', 'late']).describe('late = one is due for more than ten minutes'),
});
export type Status = z.infer<typeof statusSchema>;

/** Everybody can ask, so one question to the database is the answer for this long. */
const KEEP_STATUS_MS = 15_000;

// The setting of the database counts for new connections, and one that is open keeps its own. So look at both.
// pg supports query_timeout per query, but @types/pg does not list it.
const STATUS_QUERY: QueryConfig & { query_timeout: number } = {
  text: `select
      current_setting('transaction_read_only') = 'on' or exists (
        select from pg_db_role_setting join pg_database on pg_database.oid = setdatabase
        where datname = current_database() and setrole = 0
          and 'default_transaction_read_only=on' = any (setconfig)
      ) as "isReadOnly",
      exists (
        select from pgboss.job where name = 'system.heartbeat'
          and completed_on > now() - interval '5 minutes'
      ) as "isWorking",
      exists (
        select from pgboss.job where state in ('created', 'retry')
          and start_after < now() - interval '10 minutes'
      ) as "isBehind"`,
  query_timeout: 2_000,
};

/** Whether all works, also in the background: for the monitor (GET /status), and for the dashboard of the owner. */
export function createStatusReader(
  pool: Queryable,
  log: Pick<FastifyBaseLogger, 'warn'>,
): () => Promise<Status> {
  async function readStatus(): Promise<Status> {
    try {
      const { rows } =
        await pool.query<Record<'isReadOnly' | 'isWorking' | 'isBehind', boolean>>(STATUS_QUERY);
      return {
        database: rows[0]?.isReadOnly === true ? 'read_only' : 'ok',
        worker: rows[0]?.isWorking === true ? 'ok' : 'late',
        jobs: rows[0]?.isBehind === false ? 'ok' : 'late',
      };
    } catch (error) {
      log.warn({ err: error }, 'the database does not answer');
      return { database: 'down', worker: 'late', jobs: 'late' }; // both need the database
    }
  }
  let last: { at: number; status: Promise<Status> } | undefined;
  return () => {
    if (last === undefined || Date.now() - last.at > KEEP_STATUS_MS) {
      last = { at: Date.now(), status: readStatus() };
    }
    return last.status;
  };
}

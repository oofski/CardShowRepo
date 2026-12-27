import { createSchemaCheck, type Queryable } from '@app/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { QueryConfig } from 'pg';
import { z } from 'zod';

interface HealthOptions {
  isDatabaseReady: () => Promise<boolean>;
  pool: Queryable;
}

const statusSchema = z.object({
  database: z
    .enum(['ok', 'read_only', 'down'])
    .describe('read_only = its disk is nearly full. People can look, and nobody can save anything'),
  worker: z.enum(['ok', 'late']).describe('late = it has done nothing for five minutes'),
  jobs: z.enum(['ok', 'late']).describe('late = one is due for more than ten minutes'),
});
type Status = z.infer<typeof statusSchema>;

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

const NOT_READY = {
  database: 'not ready: the database does not answer',
  migration: 'not ready: the migration of this version has not run',
};

/** For the host, not for clients, so these are outside /v1. Successful checks are not logged. */
export const healthRoutes: FastifyPluginAsyncZod<HealthOptions> = async (app, options) => {
  const { isDatabaseReady, pool } = options;
  const isMigrated = createSchemaCheck(pool);

  async function findProblem(): Promise<keyof typeof NOT_READY | undefined> {
    try {
      if (!(await isDatabaseReady())) return 'database';
      return (await isMigrated()) ? undefined : 'migration';
    } catch {
      return 'database';
    }
  }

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
      app.log.warn({ err: error }, 'the database does not answer');
      return { database: 'down', worker: 'late', jobs: 'late' }; // both need the database
    }
  }
  let last: { at: number; status: Promise<Status> } | undefined;

  app.get(
    '/health',
    {
      logLevel: 'warn',
      schema: {
        summary: 'Is the process running?',
        description: 'Does not touch the database, so a database outage does not restart the API.',
        tags: ['Operations'],
        response: { 200: z.object({ status: z.literal('ok') }) },
      },
    },
    async () => ({ status: 'ok' as const }),
  );

  app.get(
    '/ready',
    {
      logLevel: 'warn',
      schema: {
        summary: 'Can the API serve requests?',
        description:
          'Checks the database, and that it has all migrations of this version. While this returns 503, send traffic elsewhere.',
        tags: ['Operations'],
        response: {
          200: z.object({ status: z.literal('ready') }),
          503: z.object({
            status: z.literal('not_ready'),
            reason: z.enum(['database', 'migration']),
          }),
        },
      },
    },
    async (req, reply) => {
      const reason = await findProblem();
      if (reason === undefined) return { status: 'ready' as const };
      req.log.warn(NOT_READY[reason]);
      return reply.code(503).send({ status: 'not_ready', reason });
    },
  );

  app.get(
    '/status',
    {
      logLevel: 'warn',
      schema: {
        summary: 'Does everything work, also in the background?',
        description:
          'For the one monitor that wakes a person. 503 when something is not ok. The API goes on without the worker, so this is no reason to restart the API or to send traffic elsewhere.',
        tags: ['Operations'],
        response: { 200: statusSchema, 503: statusSchema },
      },
    },
    async (_req, reply) => {
      if (last === undefined || Date.now() - last.at > KEEP_STATUS_MS) {
        last = { at: Date.now(), status: readStatus() };
      }
      const status = await last.status;
      const isFine = Object.values(status).every((part) => part === 'ok');
      return reply.code(isFine ? 200 : 503).send(status);
    },
  );
};

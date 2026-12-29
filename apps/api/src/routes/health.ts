import { createSchemaCheck, type Queryable } from '@app/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { createStatusReader, statusSchema } from '../status.ts';

interface HealthOptions {
  isDatabaseReady: () => Promise<boolean>;
  pool: Queryable;
}

const NOT_READY = {
  database: 'not ready: the database does not answer',
  migration: 'not ready: the migration of this version has not run',
};

/** For the host, not for clients, so these are outside /v1. Successful checks are not logged. */
export const healthRoutes: FastifyPluginAsyncZod<HealthOptions> = async (app, options) => {
  const { isDatabaseReady, pool } = options;
  const isMigrated = createSchemaCheck(pool);
  const readStatus = createStatusReader(pool, app.log);

  async function findProblem(): Promise<keyof typeof NOT_READY | undefined> {
    try {
      if (!(await isDatabaseReady())) return 'database';
      return (await isMigrated()) ? undefined : 'migration';
    } catch {
      return 'database';
    }
  }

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
      const status = await readStatus();
      const isFine = Object.values(status).every((part) => part === 'ok');
      return reply.code(isFine ? 200 : 503).send(status);
    },
  );
};

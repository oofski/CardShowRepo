import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

interface HealthOptions {
  isDatabaseReady: () => Promise<boolean>;
}

/** For the host, not for clients, so these are outside /v1. Successful checks are not logged. */
export const healthRoutes: FastifyPluginAsyncZod<HealthOptions> = async (app, options) => {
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
        description: 'Checks the database. While this returns 503, send traffic elsewhere.',
        tags: ['Operations'],
        response: {
          200: z.object({ status: z.literal('ready') }),
          503: z.object({ status: z.literal('not_ready'), reason: z.literal('database') }),
        },
      },
    },
    async (req, reply) => {
      if (await options.isDatabaseReady()) return { status: 'ready' as const };
      req.log.warn('not ready: the database does not answer');
      return reply.code(503).send({ status: 'not_ready', reason: 'database' });
    },
  );
};

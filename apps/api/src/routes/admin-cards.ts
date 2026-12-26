import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { JobSender } from '@app/db';
import type { Pool } from 'pg';

/** Correcting and joining cards of the catalog, for admins. */
export const adminCardRoutes: FastifyPluginAsyncZod<{ pool: Pool; jobs: JobSender }> = async (
  app,
) => {
  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });
};

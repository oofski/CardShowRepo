import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';

/** What someone should know, in one list. */
export const notificationRoutes: FastifyPluginAsyncZod<{ pool: Pool }> = async (app) => {
  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });
};

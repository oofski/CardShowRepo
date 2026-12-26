import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';

/** Items, sellers and shows that someone follows (SELL-2). */
export const followRoutes: FastifyPluginAsyncZod<{ pool: Pool }> = async (app) => {
  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });
};

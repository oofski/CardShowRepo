import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';

/** Cards that someone looks for, and price alerts (SELL-2). */
export const wantRoutes: FastifyPluginAsyncZod<{ pool: Pool }> = async (app) => {
  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });
};

import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';

/** What a card is worth: the page of a card or a box, comps, and the feed of sales (DEAL-3, COMP-1). */
export const marketRoutes: FastifyPluginAsyncZod<{ pool: Pool }> = async (app) => {
  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });
};

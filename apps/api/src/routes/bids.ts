import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import type { MoneyRouteOptions } from './money-options.ts';

/** Public bids (DEAL-2, DEAL-5). */
export const bidRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async (app) => {
  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });
};

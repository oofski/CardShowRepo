import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import type { PhotoRouteOptions } from './photos.ts';

/** Taking an item or a rating down, for admins. */
export const adminItemRoutes: FastifyPluginAsyncZod<PhotoRouteOptions> = async (app) => {
  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });
};

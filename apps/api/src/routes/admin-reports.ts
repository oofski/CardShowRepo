import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';

import type { PhotoRouteOptions } from './photos.ts';

/** What people have reported, for admins. */
export const adminReportRoutes: FastifyPluginAsyncZod<PhotoRouteOptions> = async (app) => {
  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });
};

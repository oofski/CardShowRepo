import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';

/** What an admin has decided about someone, and their answer. Also for suspended people. */
export const noticeRoutes: FastifyPluginAsyncZod<{ pool: Pool }> = async (app) => {
  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });
};

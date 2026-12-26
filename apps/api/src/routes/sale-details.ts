import { createDatabase } from '@app/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { errorBodySchema } from '../errors.ts';
import { loadSaleDetails, saleDetailSchema } from '../sale-details.ts';
import type { MoneyRouteOptions } from './money-options.ts';

export const saleDetailRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async (
  app,
  { pool, storage, reportError },
) => {
  const db = createDatabase(pool);

  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  // Without a level: whoever is in a deal must be able to follow it, also after a new email address.
  app.get(
    '/sales/:saleId',
    {
      config: { access: { who: 'account' } },
      schema: {
        summary: 'Show a sale or purchase',
        tags: ['Sales'],
        params: z.object({ saleId: z.uuid() }),
        response: { 200: saleDetailSchema, 404: errorBodySchema },
      },
    },
    (req) =>
      loadSaleDetails(
        { db, storage, onUnavailable: (error) => reportError(error, { requestId: req.id }) },
        accountOf(req),
        req.params.saleId,
      ),
  );
};

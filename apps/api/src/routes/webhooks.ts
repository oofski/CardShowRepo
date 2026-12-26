import { withTransaction } from '@app/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { errorBodySchema } from '../errors.ts';
import { keepEvent, readEvent } from '../webhooks.ts';
import type { MoneyRouteOptions } from './money-options.ts';

/** An event only says what to look at, so it is small. */
const MOST_BYTES = 64 * 1024;

/** In a plugin of its own, because it needs the body as it came, byte for byte. */
export const webhookRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async (
  app,
  { pool, payments, jobs },
) => {
  app.removeAllContentTypeParsers(); // only in here
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.post(
    '/webhooks/stripe',
    {
      config: { access: { who: 'anyone' } },
      bodyLimit: MOST_BYTES,
      schema: {
        summary: 'Take an event of the payment provider',
        description:
          'Only for Stripe, which signs what it sends in the header stripe-signature. Anything else gets a 400 ' +
          'with invalid_signature.',
        tags: ['Webhooks'],
        response: {
          200: z.object({ received: z.literal(true) }),
          400: errorBodySchema,
          413: errorBodySchema,
          500: errorBodySchema,
          503: errorBodySchema,
        },
      },
    },
    async (req) => {
      const { 'stripe-signature': signature } = req.headers;
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const event = readEvent(
        payments,
        body,
        typeof signature === 'string' ? signature : undefined,
      );
      if (event !== null) await withTransaction(pool, (tx) => keepEvent(tx, jobs, event));
      return { received: true as const };
    },
  );
};

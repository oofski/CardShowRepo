import { createDatabase, withTransaction } from '@app/db';
import { GRANTED_PLANS, PLANS } from '@app/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { adminSellerSchema, listSellers, SELLER_LISTS } from '../admin-sellers.ts';
import { errorBodySchema } from '../errors.ts';
import { handleSchema } from '../fields.ts';
import { grantPlan } from '../sellers.ts';
import { loadPlan } from '../subscriptions.ts';
import type { MoneyRouteOptions } from './money-options.ts';
import { subscriptionSchema } from './subscriptions.ts';

export const adminSellerRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async (
  app,
  { pool, jobs },
) => {
  const db = createDatabase(pool);

  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.get(
    '/admin/sellers',
    {
      config: { access: { who: 'admin' } },
      schema: {
        summary: 'Review sellers',
        description:
          'needs_us: Stripe has closed their account, and only a person can help. trusted: those with the decision ' +
          'of an admin. Stripe checks the identity of a seller, so we never see a document. The newest first. For ' +
          'the next page, send "next" as "after".',
        tags: ['Admin'],
        querystring: z.strictObject({
          show: z.enum(SELLER_LISTS),
          after: z.string().max(100).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(30),
        }),
        response: {
          200: z.object({ sellers: z.array(adminSellerSchema), next: z.string().nullable() }),
        },
      },
    },
    (req) => listSellers(db, req.query),
  );

  app.patch(
    '/admin/sellers/:handle',
    {
      config: { access: { who: 'admin' } },
      schema: {
        summary: 'Give a seller a plan without a payment, or take it back',
        description:
          'The larger one of this plan and the paid one counts. A paid one is cancelled for the end of its ' +
          'month, which can take a moment to show. The handle is that of the owner. A 409 is own_account: ' +
          'another admin has to do it.',
        tags: ['Admin'],
        params: z.object({ handle: handleSchema }),
        body: z.strictObject({
          grantedPlan: z.enum(GRANTED_PLANS).nullable().describe('null = only what they pay for'),
        }),
        response: {
          200: z.object({
            handle: z.string(),
            plan: z.enum(PLANS),
            grantedPlan: z.enum(GRANTED_PLANS).nullable(),
            subscription: subscriptionSchema.nullable(),
          }),
          404: errorBodySchema,
          409: errorBodySchema,
        },
      },
    },
    (req) =>
      withTransaction(pool, async (tx) => {
        const { handle } = req.params;
        const { grantedPlan } = req.body;
        const actorId = accountOf(req).id;
        const sellerId = await grantPlan(tx, jobs, { handle, grantedPlan, actorId });
        const { plan, subscription } = await loadPlan(tx, sellerId);
        return { handle, plan, grantedPlan, subscription };
      }),
  );
};

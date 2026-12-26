import { createDatabase } from '@app/db';
import { PAID_PLANS, PLANS } from '@app/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf, ownSellerIdOf } from '../access.ts';
import { errorBodySchema } from '../errors.ts';
import { cancelPlan, loadPlan, openPortal, startCheckout } from '../subscriptions.ts';
import type { MoneyRouteOptions } from './money-options.ts';

export const subscriptionSchema = z
  .object({
    plan: z.enum(PAID_PLANS),
    priceCents: z
      .int()
      .min(0)
      .describe('For a month. It can be an older price than the present one'),
    currency: z.literal('USD'),
    state: z
      .enum(['active', 'past_due', 'stopped'])
      .describe(
        'past_due: the last renewal could not be paid, and the plan stays until payBefore. stopped: it ' +
          'does not count at the moment',
      ),
    paidUntil: z.date().nullable().describe('null while something is not paid'),
    endsAt: z.date().nullable().describe('It is cancelled and ends then. null = it goes on'),
    payBefore: z.date().nullable(),
  })
  .meta({ id: 'Subscription' });

export const planSchema = z
  .object({
    plan: z.enum(PLANS),
    from: z.enum(['free', 'subscription', 'granted']).describe('granted: we gave it, for nothing'),
    subscription: subscriptionSchema.nullable().describe('null = nothing is paid for'),
    published: z.object({
      count: z.int().min(0).describe('Can be above the limit after a change to a smaller plan'),
      limit: z.int().nullable().describe('null = no limit'),
    }),
  })
  .meta({ id: 'SellerPlan' });

const tags = ['Plans'];
// Without a level: whoever changes their email address must still be able to cancel.
const owner = { access: { who: 'seller_owner' } } as const;
const linkSchema = z.object({ url: z.url().describe('Opens private data. Never keep it') });

/** The plan of the seller account that the caller owns. */
export const subscriptionRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async (app, deps) => {
  const db = createDatabase(deps.pool);

  app.get(
    '/subscriptions',
    {
      config: owner,
      schema: { summary: 'Show the plan', tags, response: { 200: planSchema } },
    },
    (req) => loadPlan(db, ownSellerIdOf(req)),
  );

  app.post(
    '/subscriptions',
    {
      config: {
        access: { who: 'seller_owner', minLevel: 1 },
        limit: 'payments',
        needsPayments: true,
      },
      schema: {
        summary: 'Buy a plan',
        description:
          'Gives a page of the payment provider to send the seller to, or the same one again (200) while it ' +
          'is open. When they are back, call POST /seller/refresh. A 409 is already_subscribed (show the ' +
          'plan, it is changed on the page of POST /subscriptions/portal), plan_granted (they have one from ' +
          'us, so do not offer any) or other_plan (they chose another one at the same moment, for example ' +
          'on another phone: let them choose again).',
        tags,
        body: z.strictObject({ plan: z.enum(PAID_PLANS) }),
        response: {
          200: linkSchema.extend({ expiresAt: z.date() }),
          201: linkSchema.extend({ expiresAt: z.date() }),
          409: errorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const author = { sellerId: ownSellerIdOf(req), userId: accountOf(req).id };
      const { isNew, ...page } = await startCheckout(deps, author, req.body.plan);
      return reply.code(isNew ? 201 : 200).send(page);
    },
  );

  app.post(
    '/subscriptions/portal',
    {
      config: { ...owner, limit: 'payments' },
      schema: {
        summary: 'Open the page to change the plan or the card',
        description:
          'A page of the payment provider, also with the invoices. When the seller is back, call POST ' +
          '/seller/refresh. A 409 is no_subscription (they never had a plan to pay for, so offer them one) or ' +
          'payments_off.',
        tags,
        response: { 200: linkSchema, 409: errorBodySchema },
      },
    },
    (req) => openPortal(deps, ownSellerIdOf(req)),
  );

  app.post(
    '/subscriptions/cancel',
    {
      config: { ...owner, limit: 'payments' },
      schema: {
        summary: 'Cancel the plan',
        description:
          'It runs to the end of the month that is paid, or ends now when the last renewal could not be ' +
          'paid. A page to buy one that is still open is closed. Items and staff stay. A 409 is ' +
          'no_subscription (there was never one, so show the plan again) or payments_off.',
        tags,
        response: { 200: planSchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const sellerId = ownSellerIdOf(req);
      await cancelPlan(deps, { sellerId, userId: accountOf(req).id });
      return loadPlan(db, sellerId);
    },
  );
};

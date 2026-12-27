import { createDatabase, withTransaction } from '@app/db';
import { PAYOUT_NEEDS } from '@app/domain';
import { syncPayouts, syncPlan } from '@app/payments';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf, ownSellerIdOf } from '../access.ts';
import { errorBodySchema } from '../errors.ts';
import { emailSchema, idSchema } from '../fields.ts';
import {
  inviteStaff,
  listMembers,
  listPendingInvites,
  loadPayouts,
  openSellerAccount,
  removeStaff,
  revokeInvite,
  startOnboarding,
} from '../sellers.ts';
import { loadPlan } from '../subscriptions.ts';
import { membershipSchema } from './me.ts';
import type { MoneyRouteOptions } from './money-options.ts';
import { planSchema } from './subscriptions.ts';

const memberSchema = z
  .object({
    userId: idSchema,
    handle: z.string(),
    displayName: z.string(),
    role: z.enum(['owner', 'staff']),
    since: z.date(),
  })
  .meta({ id: 'SellerMember' });

const inviteSchema = z
  .object({ id: idSchema, email: z.string(), expiresAt: z.date() })
  .meta({ id: 'StaffInvite' });

const payoutsSchema = z
  .object({
    enabled: z.boolean().describe('We can pay the seller, so they can sell online'),
    need: z
      .enum(PAYOUT_NEEDS)
      .nullable()
      .describe(
        'details: send them to POST /seller/onboarding again, also while enabled is still true. review: ' +
          'they can only wait. support: they have to write to us',
      ),
  })
  .meta({ id: 'Payouts' });

const tags = ['Seller'];
const owner = { access: { who: 'seller_owner', minLevel: 1 } } as const;

/** Everything here acts on the seller account that the caller owns. Staff have no access to it. */
export const sellerRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async (app, deps) => {
  const { pool } = deps;
  const db = createDatabase(pool);

  app.post(
    '/seller',
    {
      config: { access: { who: 'account', minLevel: 1 } },
      schema: {
        summary: 'Open a seller account',
        description:
          'On the free plan. Needs a confirmed email address and phone number. A 409 is seller_exists: they ' +
          'have one already, so load GET /me.',
        tags,
        response: { 201: membershipSchema, 409: errorBodySchema },
      },
    },
    async (req, reply) => {
      const { id, user } = accountOf(req);
      const { handle, displayName } = user;
      const seller = await withTransaction(pool, (tx) => openSellerAccount(tx, id));
      return reply.code(201).send({
        sellerId: seller.id,
        role: 'owner',
        plan: seller.plan,
        payoutsEnabled: seller.payoutsEnabled,
        seller: { handle, displayName },
      });
    },
  );

  app.post(
    '/seller/onboarding',
    {
      config: { ...owner, limit: 'payments' },
      schema: {
        summary: 'Start or continue the ID and payout check',
        description:
          'Gives a page of the payment provider to send the seller to. Once the check is done, it is the one ' +
          'with their payouts. The link works once and for minutes, so ask for a new one with each tap. When ' +
          'they are back, call POST /seller/refresh. A 409 is payouts_blocked (only our support can help) or ' +
          'payments_off (nobody can begin the check at the moment, and whoever has begun can go on).',
        tags,
        response: { 200: z.object({ url: z.url() }), 409: errorBodySchema },
      },
    },
    (req) => startOnboarding(deps, ownSellerIdOf(req)),
  );

  app.get(
    '/seller/onboarding',
    {
      config: owner,
      schema: {
        summary: 'Show how far the ID and payout check is',
        tags,
        response: { 200: payoutsSchema },
      },
    },
    (req) => loadPayouts(db, ownSellerIdOf(req)),
  );

  app.post(
    '/seller/refresh',
    {
      // Without a level, like the plan: both can have changed on a page of the provider.
      config: { access: { who: 'seller_owner' }, limit: 'payments' },
      schema: {
        summary: 'Look at the payment provider again',
        description:
          'For the pages where a seller comes back from the check, from buying a plan and from its portal. ' +
          'Then nobody has to wait until the provider tells us. A 409 is payments_off.',
        tags,
        response: {
          200: z.object({ subscription: planSchema, payouts: payoutsSchema }),
          409: errorBodySchema,
        },
      },
    },
    async (req) => {
      const sellerId = ownSellerIdOf(req);
      await syncPlan(deps, sellerId);
      await syncPayouts(deps, sellerId);
      return {
        subscription: await loadPlan(db, sellerId),
        payouts: await loadPayouts(db, sellerId),
      };
    },
  );

  app.get(
    '/seller/members',
    {
      config: owner,
      schema: {
        summary: 'List the owner and the staff',
        tags,
        response: { 200: z.object({ members: z.array(memberSchema) }) },
      },
    },
    async (req) => ({ members: await listMembers(db, ownSellerIdOf(req)) }),
  );

  app.delete(
    '/seller/members/:userId',
    {
      config: owner,
      schema: {
        summary: 'Remove someone from the staff',
        description: 'They lose access with their next request.',
        tags,
        params: z.object({ userId: idSchema }),
        response: { 204: z.null(), 404: errorBodySchema },
      },
    },
    async (req, reply) => {
      const { userId } = req.params;
      const change = { sellerId: ownSellerIdOf(req), actorId: accountOf(req).id, userId };
      await withTransaction(pool, (tx) => removeStaff(tx, change));
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/seller/invites',
    {
      config: owner,
      schema: {
        summary: 'List the pending staff invites',
        tags,
        response: { 200: z.object({ invites: z.array(inviteSchema) }) },
      },
    },
    async (req) => ({ invites: await listPendingInvites(db, ownSellerIdOf(req)) }),
  );

  app.post(
    '/seller/invites',
    {
      config: owner,
      schema: {
        summary: 'Invite someone to the staff',
        description:
          'Needs a plan with staff logins, and is refused with 403 plan_required without one: offer the plans. ' +
          'Whoever confirms this email address, and a phone number, can accept. The app does not send the ' +
          'invite, so tell the person. Inviting them again starts the time anew.',
        tags,
        body: z.object({ email: emailSchema }),
        response: { 201: inviteSchema },
      },
    },
    async (req, reply) => {
      const { email } = req.body;
      const change = { sellerId: ownSellerIdOf(req), actorId: accountOf(req).id, email };
      return reply.code(201).send(await withTransaction(pool, (tx) => inviteStaff(tx, change)));
    },
  );

  app.delete(
    '/seller/invites/:inviteId',
    {
      config: owner,
      schema: {
        summary: 'Take back a pending invite',
        tags,
        params: z.object({ inviteId: idSchema }),
        response: { 204: z.null(), 404: errorBodySchema },
      },
    },
    async (req, reply) => {
      const { inviteId } = req.params;
      const change = { sellerId: ownSellerIdOf(req), actorId: accountOf(req).id, inviteId };
      await withTransaction(pool, (tx) => revokeInvite(tx, change));
      return reply.code(204).send(null);
    },
  );
};

import { createDatabase, withTransaction } from '@app/db';
import type { PayoutProvider } from '@app/providers';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf, ownSellerIdOf } from '../access.ts';
import { errorBodySchema } from '../errors.ts';
import { emailSchema } from '../fields.ts';
import {
  inviteStaff,
  listMembers,
  listPendingInvites,
  openSellerAccount,
  removeStaff,
  revokeInvite,
  startOnboarding,
} from '../sellers.ts';
import { membershipSchema } from './me.ts';

const memberSchema = z
  .object({
    userId: z.uuid(),
    handle: z.string(),
    displayName: z.string(),
    role: z.enum(['owner', 'staff']),
    since: z.date(),
  })
  .meta({ id: 'SellerMember' });

const inviteSchema = z
  .object({ id: z.uuid(), email: z.string(), expiresAt: z.date() })
  .meta({ id: 'StaffInvite' });

const tags = ['Seller'];
const owner = { access: { who: 'seller_owner', minLevel: 1 } } as const;

/** Everything here acts on the seller account that the caller owns. Staff have no access to it. */
export const sellerRoutes: FastifyPluginAsyncZod<{ pool: Pool; payouts: PayoutProvider }> = async (
  app,
  { pool, payouts },
) => {
  const db = createDatabase(pool);

  app.post(
    '/seller',
    {
      config: { access: { who: 'account', minLevel: 1 } },
      schema: {
        summary: 'Open a seller account',
        description: 'On the free plan. Needs a confirmed email address and phone number.',
        tags,
        response: { 201: membershipSchema, 409: errorBodySchema },
      },
    },
    async (req, reply) => {
      const seller = await withTransaction(pool, (tx) => openSellerAccount(tx, accountOf(req).id));
      return reply.code(201).send({
        sellerId: seller.id,
        role: 'owner',
        plan: seller.plan,
        payoutsEnabled: seller.payoutsEnabled,
      });
    },
  );

  app.post(
    '/seller/onboarding',
    {
      config: owner,
      schema: {
        summary: 'Start or continue the ID and payout check',
        description: 'Returns a page of the payment provider to send the seller to.',
        tags,
        response: { 200: z.object({ url: z.url() }) },
      },
    },
    (req) => startOnboarding(db, payouts, ownSellerIdOf(req)),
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
        params: z.object({ userId: z.uuid() }),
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
          'Needs a plan with staff logins. Whoever confirms this email address, and a phone number, ' +
          'can accept. The app does not send the invite, so tell the person. Inviting them again ' +
          'starts the time anew.',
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
        params: z.object({ inviteId: z.uuid() }),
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

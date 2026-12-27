import { createDatabase, withTransaction } from '@app/db';
import type { AuthProvider } from '@app/providers';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf, signedInOf } from '../access.ts';
import { errorBodySchema } from '../errors.ts';
import { idSchema } from '../fields.ts';
import { acceptInvite, listInvitesFor } from '../sellers.ts';
import { membershipSchema } from './me.ts';

const receivedInviteSchema = z
  .object({
    id: idSchema,
    sellerHandle: z.string(),
    sellerName: z.string(),
    expiresAt: z.date(),
  })
  .meta({ id: 'ReceivedInvite' });

const tags = ['Account'];
const verified = { access: { who: 'account', minLevel: 1 } } as const;

/** Invites to join the staff of a seller, seen by the person who is invited. */
export const inviteRoutes: FastifyPluginAsyncZod<{ pool: Pool; auth: AuthProvider }> = async (
  app,
  { pool, auth },
) => {
  const db = createDatabase(pool);

  /** Asked again each time: our copy can be out of date, and the address may belong to someone else now. */
  async function confirmedEmail(req: FastifyRequest): Promise<string> {
    const { email } = await auth.fetchConfirmedContacts(signedInOf(req).token);
    return email?.toLowerCase() ?? '';
  }

  app.get(
    '/invites',
    {
      config: verified,
      schema: {
        summary: 'List the staff invites for your email address',
        tags,
        response: { 200: z.object({ invites: z.array(receivedInviteSchema) }) },
      },
    },
    async (req) => ({ invites: await listInvitesFor(db, await confirmedEmail(req)) }),
  );

  app.post(
    '/invites/:inviteId/accept',
    {
      config: verified,
      schema: {
        summary: 'Join the staff of a seller',
        description:
          'A 409 is plan_required (the seller has no plan with staff logins any more: the person has to ask ' +
          'them) or already_member (load GET /me).',
        tags,
        params: z.object({ inviteId: idSchema }),
        response: { 200: membershipSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const change = {
        inviteId: req.params.inviteId,
        userId: accountOf(req).id,
        email: await confirmedEmail(req),
      };
      return withTransaction(pool, (tx) => acceptInvite(tx, change));
    },
  );
};

import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import type { AuthProvider } from '@app/providers';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf, signedInOf } from '../access.ts';
import { createAccount, type LoadedAccount, renameUser, saveContacts } from '../accounts.ts';
import { errorBodySchema } from '../errors.ts';
import { newHandleSchema, lineSchema } from '../fields.ts';

export const membershipSchema = z
  .object({
    sellerId: z.uuid(),
    role: z.enum(['owner', 'staff']),
    plan: z.enum(['free', 'seller', 'team', 'corporate']),
    payoutsEnabled: z.boolean(),
  })
  .meta({ id: 'SellerMembership' });

const meSchema = z
  .object({
    id: z.uuid(),
    handle: z.string(),
    displayName: z.string(),
    email: z.string().nullable().describe('Only when confirmed'),
    phone: z.string().nullable().describe('Only when confirmed'),
    verificationLevel: z
      .int()
      .min(0)
      .max(3)
      .describe('0 = new, 1 = email and phone, 2 = also ID and payout account, 3 = trusted'),
    isAdmin: z.boolean(),
    sellers: z.array(membershipSchema).describe('The seller accounts they own or work for'),
    createdAt: z.date(),
  })
  .meta({ id: 'Me' });

const displayName = lineSchema(50);
const tags = ['Account'];

function toMe(user: LoadedAccount['user'], sellers: LoadedAccount['memberships']) {
  return { ...user, sellers };
}

export const meRoutes: FastifyPluginAsyncZod<{ pool: Pool; auth: AuthProvider }> = async (
  app,
  { pool, auth },
) => {
  const db = createDatabase(pool);

  app.post(
    '/me',
    {
      config: { access: { who: 'signed_in' } },
      schema: {
        summary: 'Create the account',
        description:
          'After signing up with Supabase Auth. Nothing else works before this. The person confirms ' +
          `that they are ${businessConfig.minimumAge} or older. The handle cannot be changed later.`,
        tags,
        body: z.object({
          handle: newHandleSchema,
          displayName,
          confirmedAge: z
            .literal(businessConfig.minimumAge)
            .describe('The minimum age that the person has confirmed to have reached'),
        }),
        response: { 201: meSchema, 409: errorBodySchema },
      },
    },
    async (req, reply) => {
      const { token, claims } = signedInOf(req);
      const { handle, displayName: name, confirmedAge } = req.body;
      const contacts = await auth.fetchConfirmedContacts(token);
      const user = await withTransaction(pool, (tx) =>
        createAccount(tx, {
          userId: claims.userId,
          handle,
          displayName: name,
          ageConfirmed: confirmedAge,
          contacts,
        }),
      );
      return reply.code(201).send(toMe(user, []));
    },
  );

  app.get(
    '/me',
    {
      config: { access: { who: 'account' } },
      schema: {
        summary: 'Show the account',
        description:
          'Call it again with a new access token after a change of email address or phone number. ' +
          'That updates the account and its verification level.',
        tags,
        response: { 200: meSchema },
      },
    },
    async (req) => {
      const { token, claims } = signedInOf(req);
      const { id, user, memberships } = accountOf(req);
      if (claims.email === user.email && claims.phone === user.phone)
        return toMe(user, memberships);
      const contacts = await auth.fetchConfirmedContacts(token);
      const updated = await withTransaction(pool, (tx) => saveContacts(tx, id, contacts));
      return toMe(updated, memberships);
    },
  );

  app.patch(
    '/me',
    {
      config: { access: { who: 'account' } },
      schema: {
        summary: 'Change the display name',
        description: 'Email address and phone number are changed with Supabase Auth.',
        tags,
        body: z.strictObject({ displayName }),
        response: { 200: meSchema },
      },
    },
    async (req) => {
      const { id, memberships } = accountOf(req);
      return toMe(await renameUser(db, id, req.body.displayName), memberships);
    },
  );
};

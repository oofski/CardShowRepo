import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import type { AuthProvider } from '@app/providers';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf, type SignedIn, signedInOf } from '../access.ts';
import {
  createAccount,
  endSignIns,
  type LoadedAccount,
  loadMemberships,
  renameUser,
  saveContacts,
} from '../accounts.ts';
import { errorBodySchema } from '../errors.ts';
import {
  idSchema,
  isReservedName,
  newHandleSchema,
  newNameSchema,
  publicSellerSchema,
} from '../fields.ts';
import { refuse } from '../products.ts';

export const membershipSchema = z
  .object({
    sellerId: idSchema,
    role: z.enum(['owner', 'staff']),
    plan: z.enum(['free', 'seller', 'team', 'corporate']),
    payoutsEnabled: z.boolean(),
    seller: publicSellerSchema.describe('The owner, whose name the shop has'),
  })
  .meta({ id: 'SellerMembership' });

const meSchema = z
  .object({
    id: idSchema,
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
    hasSecondFactor: z
      .boolean()
      .describe(
        'Whether they have typed the code of a second factor in the last ' +
          `${businessConfig.moderation.secondFactorHours} hours. A refresh of the access token does not count. An ` +
          'admin without one has no more rights than everyone else, and gets 403 second_factor_required: ask for ' +
          'the code',
      ),
    sellers: z.array(membershipSchema).describe('The seller accounts they own or work for'),
    createdAt: z.date(),
  })
  .meta({ id: 'Me' });

const RESERVED =
  'The issue reserved_name in details means that a name looks like one of ours, such as "Card Support", has a ' +
  'check mark, or mixes Latin with Greek or Cyrillic letters. Ask for another one.';
const tags = ['Account'];

function refuseReserved(names: Record<string, string>): void {
  const reserved = Object.entries(names).filter(([, name]) => isReservedName(name));
  refuse(reserved.map(([field]) => ({ path: `/${field}`, issue: 'reserved_name' })));
}

function toMe(
  user: LoadedAccount['user'],
  sellers: LoadedAccount['memberships'],
  { hasSecondFactor }: SignedIn['claims'],
) {
  return { ...user, sellers, hasSecondFactor };
}

export const meRoutes: FastifyPluginAsyncZod<{ pool: Pool; auth: AuthProvider }> = async (
  app,
  { pool, auth },
) => {
  const db = createDatabase(pool);

  app.post(
    '/me',
    {
      config: { access: { who: 'signed_in' }, limit: 'handles' },
      schema: {
        summary: 'Create the account',
        description:
          'After signing up with Supabase Auth. Nothing else works before this. The person confirms ' +
          `that they are ${businessConfig.minimumAge} or older. The handle cannot be changed later. A 409 is ` +
          'handle_taken (somebody has it, or one that looks the same: ask for another one) or account_exists ' +
          `(load GET /me, and go on). ${RESERVED}`,
        tags,
        body: z.object({
          handle: newHandleSchema.describe('With two letters or digits next to each other'),
          displayName: newNameSchema,
          confirmedAge: z
            .literal(businessConfig.minimumAge)
            .describe('The minimum age that the person has confirmed to have reached'),
        }),
        response: { 201: meSchema, 409: errorBodySchema },
      },
    },
    async (req, reply) => {
      const { token, claims } = signedInOf(req);
      const { handle, displayName, confirmedAge } = req.body;
      refuseReserved({ handle, displayName });
      const contacts = await auth.fetchConfirmedContacts(token);
      const user = await withTransaction(pool, (tx) =>
        createAccount(tx, {
          userId: claims.userId,
          handle,
          displayName,
          ageConfirmed: confirmedAge,
          contacts,
        }),
      );
      return reply.code(201).send(toMe(user, [], claims));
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
        return toMe(user, memberships, claims);
      const contacts = await auth.fetchConfirmedContacts(token);
      const updated = await withTransaction(pool, (tx) => saveContacts(tx, id, contacts));
      return toMe(updated, memberships, claims);
    },
  );

  app.patch(
    '/me',
    {
      config: { access: { who: 'account' } },
      schema: {
        summary: 'Change the display name',
        description: `Email address and phone number are changed with Supabase Auth. ${RESERVED}`,
        tags,
        body: z.strictObject({ displayName: newNameSchema }),
        response: { 200: meSchema },
      },
    },
    async (req) => {
      const { id } = accountOf(req);
      refuseReserved(req.body);
      const user = await renameUser(db, id, req.body.displayName);
      // Their own shop has the new name too.
      return toMe(user, await loadMemberships(db, id), signedInOf(req).claims);
    },
  );

  app.post(
    '/me/sign-out',
    {
      config: { access: { who: 'signed_in' } },
      schema: {
        summary: 'Sign out on all phones',
        description:
          'Also on this one. It ends every sign-in at Supabase Auth and here: each of them gets 401 from its next ' +
          'request on, and no phone gets news any more. Without an answer, or after a 503, send it again. A 401 that ' +
          'a new access token does not help against says that it was done.',
        tags,
        response: { 204: z.null() },
      },
    },
    async (req, reply) => {
      const { token, claims } = signedInOf(req);
      await auth.endSessions(token);
      await withTransaction(pool, (tx) => endSignIns(tx, claims.userId));
      return reply.code(204).send(null);
    },
  );
};

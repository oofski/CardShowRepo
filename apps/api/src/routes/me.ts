import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import type { AuthProvider } from '@app/providers';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf, type SignedIn, signedInOf } from '../access.ts';
import {
  agreeToTerms,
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
import { collectionIdOf, viewOwn } from '../own-collection.ts';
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

export const takesOffersSchema = z
  .boolean()
  .describe(
    'People can make an offer for the cards that are only shown there. PATCH /me/collection changes it for all of ' +
      'them, and PATCH /me/collection/cards/{itemId} for one',
  );
export const ownCollectionSchema = z
  .object({
    sellerId: idSchema.describe('What its cards belong to. A shop, when it stands in sellers too'),
    isShown: z.boolean().describe('Everybody can look at it: GET /collections/{handle}'),
    count: z.int().describe('Cards, also those that only the person sees'),
    takesOffers: takesOffersSchema,
  })
  .meta({ id: 'OwnCollection' });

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
    collection: ownCollectionSchema
      .nullable()
      .describe('The cards that they keep. null = none yet, see POST /me/collection'),
    termsAgreed: z
      .string()
      .nullable()
      .describe('The newest version of the terms that they have agreed to. null = none'),
    createdAt: z.date(),
  })
  .meta({ id: 'Me' });

/** In UTC. Not today, because our clock and that of the web app can differ. */
const tomorrow = () => new Date(Date.now() + 24 * 60 * 60 * 1_000).toISOString().slice(0, 10);
const termsVersionSchema = z.iso
  .date({ abort: true })
  .refine((day) => day <= tomorrow())
  .describe('The day from which this version holds, such as 2027-03-01. Not later than tomorrow');

const RESERVED =
  'The issue reserved_name in details means that a name looks like one of ours, such as "Card Support", has a ' +
  'check mark, or mixes Latin with Greek or Cyrillic letters. Ask for another one.';
const tags = ['Account'];

function refuseReserved(names: Record<string, string>): void {
  const reserved = Object.entries(names).filter(([, name]) => isReservedName(name));
  refuse(reserved.map(([field]) => ({ path: `/${field}`, issue: 'reserved_name' })));
}

const toMe = (
  user: LoadedAccount['user'],
  sellers: LoadedAccount['memberships'],
  collection: z.input<typeof ownCollectionSchema> | null,
  { hasSecondFactor }: SignedIn['claims'],
) => ({ ...user, sellers, collection, hasSecondFactor });

export const meRoutes: FastifyPluginAsyncZod<{ pool: Pool; auth: AuthProvider }> = async (
  app,
  { pool, auth },
) => {
  const db = createDatabase(pool);
  const ownCollection = (req: FastifyRequest) => {
    const me = accountOf(req);
    return viewOwn(db, collectionIdOf(me), me.user);
  };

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
          termsAgreed: termsVersionSchema
            .optional()
            .describe(
              'The version of the terms that the person has agreed to, as in POST /me/terms. Leave it out when ' +
                'there are no terms',
            ),
        }),
        response: { 201: meSchema, 409: errorBodySchema },
      },
    },
    async (req, reply) => {
      const { token, claims } = signedInOf(req);
      const { handle, displayName, confirmedAge, termsAgreed } = req.body;
      refuseReserved({ handle, displayName });
      const contacts = await auth.fetchConfirmedContacts(token);
      const user = await withTransaction(pool, (tx) =>
        createAccount(tx, {
          userId: claims.userId,
          handle,
          displayName,
          ageConfirmed: confirmedAge,
          termsAgreed,
          contacts,
        }),
      );
      return reply.code(201).send(toMe(user, [], null, claims));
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
      const collection = await ownCollection(req);
      if (claims.email === user.email && claims.phone === user.phone)
        return toMe(user, memberships, collection, claims);
      const contacts = await auth.fetchConfirmedContacts(token);
      const updated = await withTransaction(pool, (tx) => saveContacts(tx, id, contacts));
      return toMe(updated, memberships, collection, claims);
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
      const shops = await loadMemberships(db, id);
      return toMe(user, shops, await ownCollection(req), signedInOf(req).claims);
    },
  );

  app.post(
    '/me/terms',
    {
      config: { access: { who: 'account' } },
      schema: {
        summary: 'Agree to the terms',
        description:
          'After the person has said yes to a version that they could read. Without an answer, send it again: ' +
          'the same version, or an older one than termsAgreed of GET /me, changes nothing. Whoever has not agreed ' +
          'can use everything all the same. The API does not know which versions there are, and takes every day ' +
          'until tomorrow in UTC: send the one that the person has seen.',
        tags,
        body: z.strictObject({ version: termsVersionSchema }),
        response: { 200: meSchema },
      },
    },
    async (req) => {
      const { id, memberships } = accountOf(req);
      const user = await withTransaction(pool, (tx) => agreeToTerms(tx, id, req.body.version));
      return toMe(user, memberships, await ownCollection(req), signedInOf(req).claims);
    },
  );

  app.post(
    '/me/sign-out',
    {
      // Without an account nothing would keep the time, and a lost phone would get into the one that they make next.
      config: { access: { who: 'account', evenSuspended: true } },
      schema: {
        summary: 'Sign out on all phones',
        description:
          'Also on this one, and for a suspended person too. It ends every sign-in at Supabase Auth and here: each ' +
          'of them gets 401 with signed_out from its next request on, and no phone gets news any more. Without an ' +
          'answer, or after a 503, send it again. A 401 that says signed_out, or no new access token from Supabase ' +
          'Auth because the session is over, says that it was done.',
        tags,
        response: { 204: z.null() },
      },
    },
    async (req, reply) => {
      await auth.endSessions(signedInOf(req).token);
      await withTransaction(pool, (tx) => endSignIns(tx, accountOf(req).id));
      return reply.code(204).send(null);
    },
  );
};

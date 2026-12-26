import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import { BOOTH_STATES } from '@app/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf, membershipOf } from '../access.ts';
import {
  acceptInvitation,
  claimBooth,
  claimTable,
  decideBooth,
  inviteSeller,
  leaveShow,
  listBooths,
  listSellerBooths,
  loadPublicBooth,
  loadRoster,
  loadRosterBooth,
  loadSellerBooth,
  TABLE_LENGTH,
} from '../booths.ts';
import { errorBodySchema } from '../errors.ts';
import { handleSchema, lineSchema, publicSellerSchema, showSchema } from '../fields.ts';
import { loadManagedShow } from '../shows.ts';
import { managedShowSchema } from './shows.ts';

const id = z.uuid();
const tableNumber = z
  .string()
  .nullable()
  .describe('214, 214-216, "533, 537", A12 or Lobby. null = not known yet');
const tableInput = lineSchema(TABLE_LENGTH)
  .nullable()
  .describe('As on the sign. null = not known yet');
const status = z
  .enum(BOOTH_STATES)
  .describe(
    'invited: the seller has not accepted yet. claimed: the show has not confirmed it. Everyone sees ' +
      'a booth that is claimed or confirmed',
  );

const publicBoothSchema = z
  .object({
    id,
    tableNumber,
    isConfirmed: z.boolean().describe('false = the show has not confirmed it'),
    seller: publicSellerSchema,
    itemCount: z.int().describe('What can be seen there. Never the size of the inventory'),
  })
  .meta({ id: 'Booth' });
const sellerBoothSchema = z
  .object({ id, status, tableNumber, show: showSchema })
  .meta({ id: 'SellerBooth' });
const rosterBoothSchema = z
  .object({
    id,
    status,
    tableNumber,
    seller: publicSellerSchema,
    sharesTable: z.boolean().describe('Another seller has named the same table. Some share one'),
  })
  .meta({ id: 'RosterBooth' });

const dates = z
  .array(z.iso.date())
  .min(1)
  .max(businessConfig.shows.maxDays)
  .describe(
    'The date of each day that the page of the seller shows. When the show has another day by now, the ' +
      'answer is show_moved, and the seller has to look again',
  );

const showParams = z.object({ showId: id });
const boothParams = z.object({ boothId: id });
const tags = ['Booths'];
const anyone = { access: { who: 'anyone' } } as const;
const member = { access: { who: 'seller_member', minLevel: 1 } } as const;
/** Admins and the organizer of the show. The code behind the route checks which show. */
const theShow = { access: { who: 'account' } } as const;
const publicErrors = { 400: errorBodySchema, 404: errorBodySchema, 500: errorBodySchema };
const refusals = { 404: errorBodySchema, 409: errorBodySchema };

export const boothRoutes: FastifyPluginAsyncZod<{ pool: Pool }> = async (app, { pool }) => {
  const db = createDatabase(pool);

  // A copy must not announce a show that is over, or a seller who has left.
  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.get(
    '/shows/:showId/booths',
    {
      config: anyone,
      schema: {
        summary: 'List the booths at a show',
        description:
          'All of them, by table. Only sellers in this app, so do not call it a list of all dealers. ' +
          'Empty when the show is over or cancelled.',
        tags,
        params: showParams,
        response: { 200: z.object({ booths: z.array(publicBoothSchema) }), ...publicErrors },
      },
    },
    async (req) => ({ booths: await listBooths(db, req.params.showId) }),
  );

  app.get(
    '/booths/:boothId',
    {
      config: anyone,
      schema: {
        summary: 'Show a booth',
        tags,
        params: boothParams,
        response: {
          200: publicBoothSchema.extend({ show: showSchema }).meta({ id: 'BoothAtShow' }),
          ...publicErrors,
        },
      },
    },
    (req) => loadPublicBooth(db, req.params.boothId),
  );

  app.get(
    '/seller/booths',
    {
      config: member,
      schema: {
        summary: 'List where the seller is next',
        description:
          'Shows that are not over, with open invitations and booths that a show has refused.',
        tags,
        querystring: z.strictObject({
          sellerId: id.optional(),
          isOver: z
            .literal('true')
            .optional()
            .describe('Where the seller has been instead, the last show first'),
        }),
        response: {
          200: z.object({
            booths: z.array(sellerBoothSchema),
            itemsWithoutShow: z
              .int()
              .describe('Items for the next show, while the seller is not at any show'),
          }),
          404: errorBodySchema,
        },
      },
    },
    (req) => {
      const { sellerId } = membershipOf(req, req.query.sellerId);
      return listSellerBooths(db, sellerId, req.query.isOver === 'true');
    },
  );

  app.post(
    '/shows/:showId/booths',
    {
      config: member,
      schema: {
        summary: 'Say that the seller is at a show',
        description:
          'Everyone sees it at once, as not confirmed by the show. Refused with table_taken when the ' +
          'show has confirmed another seller at this table.',
        tags,
        params: showParams,
        body: z.strictObject({
          sellerId: id.optional(),
          dates,
          tableNumber: tableInput.optional(),
        }),
        response: { 201: sellerBoothSchema, ...refusals },
      },
    },
    async (req, reply) => {
      const { showId } = req.params;
      const { sellerId } = membershipOf(req, req.body.sellerId);
      const claim = { ...req.body, showId, sellerId };
      const booth = await withTransaction(pool, async (tx) =>
        loadSellerBooth(tx, await claimBooth(tx, accountOf(req).id, claim)),
      );
      return reply.code(201).send(booth);
    },
  );

  app.patch(
    '/booths/:boothId',
    {
      config: member,
      schema: {
        summary: 'Change the table number',
        description: 'The show has to confirm the new one again.',
        tags,
        params: boothParams,
        body: z.strictObject({ tableNumber: tableInput }),
        response: { 200: sellerBoothSchema, ...refusals },
      },
    },
    async (req) => {
      const { boothId } = req.params;
      return withTransaction(pool, async (tx) => {
        await claimTable(tx, accountOf(req), boothId, req.body.tableNumber);
        return loadSellerBooth(tx, boothId);
      });
    },
  );

  app.post(
    '/booths/:boothId/accept',
    {
      config: member,
      schema: {
        summary: 'Accept the invitation of a show',
        description:
          'From now on everyone sees the booth, as confirmed. When a show that had not confirmed the ' +
          'booth has moved to other days, it is claimed again. Refused with table_taken when another ' +
          'seller has got the table by then: leave, and add the booth again with another one.',
        tags,
        params: boothParams,
        body: z.strictObject({ dates }),
        response: { 200: sellerBoothSchema, ...refusals },
      },
    },
    async (req) => {
      const { boothId } = req.params;
      return withTransaction(pool, async (tx) => {
        await acceptInvitation(tx, accountOf(req), boothId, req.body.dates);
        return loadSellerBooth(tx, boothId);
      });
    },
  );

  app.delete(
    '/booths/:boothId',
    {
      config: member,
      schema: {
        summary: 'Leave a show, or decline its invitation',
        tags,
        params: boothParams,
        response: { 204: z.null(), ...refusals },
      },
    },
    async (req, reply) => {
      const { boothId } = req.params;
      await withTransaction(pool, (tx) => leaveShow(tx, accountOf(req), boothId));
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/shows/:showId/roster',
    {
      config: theShow,
      schema: {
        summary: 'List all booths for those who run the show',
        description: 'In every state, by table. For admins and the organizer of this show.',
        tags,
        params: showParams,
        response: {
          200: z.object({ show: managedShowSchema, booths: z.array(rosterBoothSchema) }),
          404: errorBodySchema,
        },
      },
    },
    async (req) => {
      const { showId } = req.params;
      const show = await loadManagedShow(db, accountOf(req), showId);
      return { show, booths: await loadRoster(db, showId) };
    },
  );

  app.post(
    '/shows/:showId/invitations',
    {
      config: theShow,
      schema: {
        summary: 'Invite a seller to the show',
        description:
          'For admins and the organizer of this show. Nobody else sees the booth until the seller ' +
          'accepts. This is also how a refused seller can come back, without the table they had. The ' +
          'app does not send a message.',
        tags,
        params: showParams,
        body: z.strictObject({ sellerHandle: handleSchema, tableNumber: tableInput.optional() }),
        response: { 201: rosterBoothSchema, ...refusals },
      },
    },
    async (req, reply) => {
      const { showId } = req.params;
      const booth = await withTransaction(pool, async (tx) => {
        const boothId = await inviteSeller(tx, accountOf(req), showId, req.body);
        return loadRosterBooth(tx, showId, boothId);
      });
      return reply.code(201).send(booth);
    },
  );

  app.patch(
    '/shows/:showId/booths/:boothId',
    {
      config: theShow,
      schema: {
        summary: 'Confirm or refuse a booth, or give it a table',
        description:
          'For admins and the organizer of this show. Send the table number that you see when you ' +
          'confirm, because the seller can change it at the same moment. Two sellers can get the ' +
          'same table. A refused seller cannot add themselves again.',
        tags,
        params: z.object({ showId: id, boothId: id }),
        body: z
          .strictObject({
            decision: z.enum(['confirm', 'refuse']).optional(),
            tableNumber: tableInput.optional(),
          })
          .refine((body) => Object.keys(body).length > 0, 'Name at least one change'),
        response: { 200: rosterBoothSchema, ...refusals },
      },
    },
    async (req) => {
      const { showId, boothId } = req.params;
      return withTransaction(pool, async (tx) => {
        await decideBooth(tx, accountOf(req), { showId, boothId }, req.body);
        return loadRosterBooth(tx, showId, boothId);
      });
    },
  );
};

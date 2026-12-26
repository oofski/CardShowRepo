import { createDatabase, withTransaction } from '@app/db';
import { DEAL_SIDES, OFFER_CHANNELS } from '@app/domain';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf, membershipOf } from '../access.ts';
import { loadOffers, offerSchema } from '../deal-views.ts';
import { errorBodySchema } from '../errors.ts';
import { centsSchema } from '../fields.ts';
import {
  acceptOffer,
  cancelHold,
  counterOffer,
  createOffer,
  endOffer,
  findDeals,
  findTurns,
  noSuch,
} from '../offers.ts';
import type { PhotoRouteOptions } from './photos.ts';

const id = z.uuid().toLowerCase();
const terms = {
  clientId: z
    .uuid()
    .optional()
    .describe('An id that the app makes. The same one again changes nothing and answers 200'),
  amountCents: centsSchema.min(1).describe('For the item, without shipping'),
  shippingPaidBy: z
    .enum(DEAL_SIDES)
    .optional()
    .describe('Only online. The seller, when it is left out'),
  shippingCents: centsSchema
    .min(1)
    .optional()
    .describe('Required when the buyer pays for shipping, and only then'),
};
const offerParams = z.object({ offerId: id });
const refusals = { 404: errorBodySchema, 409: errorBodySchema };
const tags = ['Offers'];
const account = { access: { who: 'account' } } as const;
/** For everything that can lead to a deal (TRUST-2). */
const verified = { access: { who: 'account', minLevel: 1 } } as const;

/** Why an answer to an offer is refused. */
const ANSWERS =
  'offer_closed (load it again), not_your_turn, on_hold, own_item, contact_closed, not_sold_online';

export const offerRoutes: FastifyPluginAsyncZod<Omit<PhotoRouteOptions, 'jobs'>> = async (
  app,
  { pool, storage, reportError },
) => {
  const db = createDatabase(pool);

  const load = (req: FastifyRequest, offerIds: readonly string[]) => {
    const onUnavailable = (error: unknown) => reportError(error, { requestId: req.id });
    return loadOffers({ db, storage, onUnavailable }, accountOf(req), offerIds);
  };
  async function show(req: FastifyRequest, offerId: string) {
    const [offer] = await load(req, [offerId]);
    if (offer === undefined) throw noSuch('offer');
    return offer;
  }

  // Private, and out of date in minutes.
  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.post(
    '/items/:itemId/offers',
    {
      config: verified,
      schema: {
        summary: 'Make an offer',
        description:
          'booth: only while the item is at a show that is on. online: only for an item that ships. It ' +
          'holds nothing until the seller accepts it, and it is over at expiresAt. A 409 is one of own_item, ' +
          'contact_closed, coming_soon, on_hold, show_not_on, not_sold_online, above_price, offer_open and ' +
          'too_many_offers.',
        tags,
        params: z.object({ itemId: id }),
        body: z.strictObject({ ...terms, channel: z.enum(OFFER_CHANNELS) }),
        response: { 200: offerSchema, 201: offerSchema, ...refusals },
      },
    },
    async (req, reply) => {
      const { offerId, isNew } = await withTransaction(pool, (tx) =>
        createOffer(tx, accountOf(req), req.params.itemId, req.body),
      );
      return reply.code(isNew ? 201 : 200).send(await show(req, offerId));
    },
  );

  app.get(
    '/offers/:offerId',
    {
      config: account,
      schema: {
        summary: 'Show an offer',
        tags,
        params: offerParams,
        response: {
          200: offerSchema
            .extend({
              turns: z.array(offerSchema).describe('The whole negotiation, the first offer first'),
            })
            .meta({ id: 'OfferWithTurns' }),
          404: errorBodySchema,
        },
      },
    },
    async (req) => {
      const { offerId } = req.params;
      const turns = await load(req, await findTurns(db, offerId));
      const offer = turns.find((turn) => turn.id === offerId);
      if (offer === undefined) throw noSuch('offer');
      return { ...offer, turns };
    },
  );

  app.post(
    '/offers/:offerId/accept',
    {
      config: verified,
      schema: {
        summary: 'Accept an offer',
        description:
          'The item is held for the buyer, and all other offers for it expire. Sending it again changes ' +
          `nothing. A 409 is one of ${ANSWERS}.`,
        tags,
        params: offerParams,
        response: { 200: offerSchema, ...refusals },
      },
    },
    async (req) => {
      const { offerId } = req.params;
      await withTransaction(pool, (tx) => acceptOffer(tx, accountOf(req), offerId));
      return show(req, offerId);
    },
  );

  app.post(
    '/offers/:offerId/counter',
    {
      config: verified,
      schema: {
        summary: 'Answer an offer with other terms',
        description:
          'Closes it for good and makes a new one, with a full new time, that the other side answers. Send ' +
          `all terms: nothing is taken over, also not who pays for shipping. A 409 is one of ${ANSWERS} and ` +
          'above_price.',
        tags,
        params: offerParams,
        body: z.strictObject(terms),
        response: { 200: offerSchema, 201: offerSchema, ...refusals },
      },
    },
    async (req, reply) => {
      const { offerId, isNew } = await withTransaction(pool, (tx) =>
        counterOffer(tx, accountOf(req), req.params.offerId, req.body),
      );
      return reply.code(isNew ? 201 : 200).send(await show(req, offerId));
    },
  );

  for (const [path, status, summary] of [
    ['decline', 'declined', 'Decline an offer of the other side'],
    ['withdraw', 'withdrawn', 'Take back an offer of your own side'],
  ] as const) {
    app.post(
      `/offers/:offerId/${path}`,
      {
        config: account,
        schema: {
          summary,
          description:
            'Sending it again changes nothing. A 409 is offer_closed or not_your_turn: load it again.',
          tags,
          params: offerParams,
          response: { 200: offerSchema, ...refusals },
        },
      },
      async (req) => {
        const { offerId } = req.params;
        await withTransaction(pool, (tx) => endOffer(tx, accountOf(req), offerId, status));
        return show(req, offerId);
      },
    );
  }

  app.post(
    '/reservations/:reservationId/cancel',
    {
      config: account,
      schema: {
        summary: 'End a hold early',
        description:
          'Either side can. The item is free at once, and offers that closed because of the hold stay ' +
          'closed. Sending it again changes nothing. A 409 is hold_over: something else has ended it before.',
        tags,
        params: z.object({ reservationId: id }),
        response: { 200: offerSchema, ...refusals },
      },
    },
    async (req) => {
      const { reservationId } = req.params;
      return show(
        req,
        await withTransaction(pool, (tx) => cancelHold(tx, accountOf(req), reservationId)),
      );
    },
  );

  app.get(
    '/deals',
    {
      config: account,
      schema: {
        summary: 'List your offers and holds',
        description:
          'What you offered, and what the sellers that you work for were offered. One row for each ' +
          'negotiation, with its last turn, newest first. For the next page, send "next" as "after".',
        tags,
        querystring: z
          .strictObject({
            tab: z
              .enum(['pending', 'closed'])
              .describe('pending: open, or accepted and still on hold'),
            as: z.enum(DEAL_SIDES).optional().describe('Only what you buy, or only what you sell'),
            sellerId: id.optional().describe('Only the offers to this seller. You work for it'),
            after: z.string().max(100).optional(),
            limit: z.coerce.number().int().min(1).max(100).default(30),
          })
          .refine((query) => query.as !== 'buyer' || query.sellerId === undefined, {
            path: ['sellerId'],
          }),
        response: {
          200: z.object({
            deals: z.array(offerSchema),
            waiting: z
              .int()
              .describe(
                'How many open offers wait for your answer, on all pages and for both tabs',
              ),
            next: z.string().nullable(),
          }),
          404: errorBodySchema,
        },
      },
    },
    async (req) => {
      const { sellerId } = req.query;
      if (sellerId !== undefined) membershipOf(req, sellerId); // 404 for a seller of someone else
      const { offerIds, ...page } = await findDeals(db, accountOf(req), req.query);
      return { ...page, deals: await load(req, offerIds) };
    },
  );
};

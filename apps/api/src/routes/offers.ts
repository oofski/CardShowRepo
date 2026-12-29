import { createDatabase, withTransaction } from '@app/db';
import { DEAL_SIDES, OFFER_CHANNELS } from '@app/domain';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf, answererOf } from '../access.ts';
import { loadOffers, offerSchema } from '../deal-views.ts';
import { errorBodySchema } from '../errors.ts';
import { centsSchema, idSchema, paymentMethodIdSchema } from '../fields.ts';
import {
  acceptOffer,
  cancelHold,
  cardForAnswer,
  cardForOffer,
  counterOffer,
  createOffer,
  endOffer,
  findDeals,
  findTurns,
  finishHold,
  noSuch,
} from '../offers.ts';
import type { MoneyRouteOptions } from './money-options.ts';

const terms = {
  clientId: idSchema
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
/** For a buyer who answers an online offer. */
const ownCard = paymentMethodIdSchema
  .optional()
  .describe(
    'Only for the buyer, online: the saved card to pay with. Without it, the one of your last offer',
  );
const offerParams = z.object({ offerId: idSchema });
const refusals = { 404: errorBodySchema, 409: errorBodySchema };
const tags = ['Offers'];
const account = { access: { who: 'account' } } as const;
/** For everything that can lead to a deal (TRUST-2). */
const verified = { access: { who: 'account', minLevel: 1 } } as const;

/** Why an answer to an offer is refused. */
const ANSWERS =
  'offer_closed (load it again), not_your_turn, on_hold, own_item, contact_closed, not_sold_online, payments_off ' +
  '(online: it can still be declined or withdrawn, and ends by itself)';

export const offerRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async (
  app,
  { pool, storage, jobs, payments, reportError },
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

  app.post(
    '/items/:itemId/offers',
    {
      config: { ...verified, limit: 'offers' },
      schema: {
        summary: 'Make an offer',
        description:
          'booth: only while the item is at a show that is on. online: only for an item that ships. It ' +
          'holds nothing until the seller accepts it, and it is over at expiresAt. When the seller accepts an ' +
          'online offer, the card is charged at once: say so before you send it. A 400 for /paymentMethodId is ' +
          'required, unknown (list the cards again) or not_at_a_booth. A 409 is one of payments_off (only online), ' +
          'address_required (PUT /me/address first), too_small and too_large (more or less than a card can pay, with the ' +
          'shipping), own_item, contact_closed, coming_soon, on_hold, show_not_on, not_sold_online, above_price, ' +
          'offer_open and too_many_offers. With inCollection it is for a card of GET /collections/{handle} whose ' +
          'takesOffers is true. Then the channel is booth, and a 409 can be for_sale (it has a listing by now) or ' +
          'no_offers (the owner takes none for it now. Nobody learns why).',
        tags,
        params: z.object({ itemId: idSchema }),
        body: z
          .strictObject({
            ...terms,
            channel: z.enum(OFFER_CHANNELS),
            paymentMethodId: paymentMethodIdSchema
              .optional()
              .describe('Required online: the saved card to pay with'),
            inCollection: z
              .boolean()
              .optional()
              .describe(
                'For a card that its owner only shows in their collection. Say before they send it that the two agree ' +
                  'themselves how to pay and hand it over, and that the app takes no money and does not hold it',
              ),
          })
          .refine(({ channel, inCollection }) => !inCollection || channel === 'booth', {
            path: ['channel'],
          }),
        response: { 200: offerSchema, 201: offerSchema, ...refusals },
      },
    },
    async (req, reply) => {
      const { itemId } = req.params;
      const { paymentMethodId: _card, ...proposed } = req.body;
      const person = accountOf(req);
      const card = await cardForOffer(db, payments, person, itemId, req.body);
      const { offerId, isNew } = await withTransaction(pool, (tx) =>
        createOffer(tx, person, itemId, proposed, card),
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
          'The item is held for the buyer, and all other offers for it expire. Online this buys the item: the ' +
          'card of the buyer is charged now, so tell a buyer before you send it. Then follow "sale". Sending it ' +
          'again changes nothing. A 400 for /paymentMethodId is required (the card of the last offer is gone), ' +
          `unknown, not_at_a_booth or not_for_the_seller. A 409 is one of ${ANSWERS}, address_required (you are ` +
          'the buyer: PUT /me/address first), buyer_not_ready (you are the seller: write to the buyer), too_small ' +
          'and too_large (a card cannot pay this: counter it).',
        tags,
        params: offerParams,
        body: z.strictObject({ paymentMethodId: ownCard }).nullish(), // null = sent without one
        response: { 200: offerSchema, ...refusals },
      },
    },
    async (req) => {
      const { offerId } = req.params;
      const person = accountOf(req);
      const wanted = req.body?.paymentMethodId;
      const card = await cardForAnswer(db, payments, person, offerId, wanted);
      await withTransaction(pool, (tx) =>
        acceptOffer(tx, { jobs, payments }, person, offerId, card),
      );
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
          'all terms: nothing is taken over, also not who pays for shipping. A 400 for /paymentMethodId is the ' +
          `same as when you accept. A 409 is one of ${ANSWERS}, above_price, too_small and too_large.`,
        tags,
        params: offerParams,
        body: z.strictObject({ ...terms, paymentMethodId: ownCard }),
        response: { 200: offerSchema, 201: offerSchema, ...refusals },
      },
    },
    async (req, reply) => {
      const { paymentMethodId, ...proposed } = req.body;
      const { offerId: answered } = req.params;
      const person = accountOf(req);
      const card = await cardForAnswer(db, payments, person, answered, paymentMethodId);
      const { offerId, isNew } = await withTransaction(pool, (tx) =>
        counterOffer(tx, payments, person, answered, proposed, card),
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
          'closed. For an online offer it is the same as POST /sales/{id}/cancel, with the same 409. Sending it ' +
          'again changes nothing. A 409 is hold_over, or online too_late or sale_over: load it again.',
        tags,
        params: z.object({ reservationId: idSchema }),
        response: { 200: offerSchema, ...refusals },
      },
    },
    async (req) => {
      const { reservationId } = req.params;
      return show(
        req,
        await withTransaction(pool, (tx) => cancelHold(tx, jobs, accountOf(req), reservationId)),
      );
    },
  );

  app.post(
    '/reservations/:reservationId/done',
    {
      config: account,
      schema: {
        summary: 'Say that the buyer has a card that was only shown',
        description:
          'Only for an offer with inCollection, and only for the side of the owner: canBeDone says whether it works now. ' +
          'The card leaves the collection for good, so ask first, and other open offers for it end. It makes no sale and ' +
          'no fee, and it is in no report. Sending it again changes nothing. A 409 is not_your_turn (the buyer cannot ' +
          'say it) or hold_over: load it again. For a card that was for sale use POST /items/{itemId}/mark-sold.',
        tags,
        params: z.object({ reservationId: idSchema }),
        response: { 200: offerSchema, ...refusals },
      },
    },
    async (req) => {
      const { reservationId } = req.params;
      const offerId = await withTransaction(pool, (tx) =>
        finishHold(tx, accountOf(req), reservationId),
      );
      return show(req, offerId);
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
          'negotiation, with its last turn, newest first. A purchase stays in "pending" until it is paid. ' +
          'After that it is in GET /sales. For the next page, send "next" as "after".',
        tags,
        querystring: z
          .strictObject({
            tab: z
              .enum(['pending', 'closed'])
              .describe('pending: open, or accepted and still on hold or not paid yet'),
            as: z.enum(DEAL_SIDES).optional().describe('Only what you buy, or only what you sell'),
            sellerId: idSchema
              .optional()
              .describe(
                'Only the offers to this seller. You work for it, or it is collection.sellerId of GET /me',
              ),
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
            paymentProblems: z
              .int()
              .describe(
                'How many of your purchases need another card or your word to the bank, whatever you asked for',
              ),
            waitingSales: z
              .int()
              .describe(
                'How many sales and purchases wait for you, whatever you asked for: a card to send, a dispute to ' +
                  'answer, a card to send back. Show them with GET /sales and open=true: isYourTurn says which',
              ),
            next: z.string().nullable(),
          }),
          404: errorBodySchema,
        },
      },
    },
    async (req) => {
      const { sellerId } = req.query;
      if (sellerId !== undefined) answererOf(req, sellerId); // 404 for a seller of someone else
      const { offerIds, ...page } = await findDeals(db, accountOf(req), req.query);
      return { ...page, deals: await load(req, offerIds) };
    },
  );
};

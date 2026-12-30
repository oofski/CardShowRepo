import { businessConfig } from '@app/config';
import { createDatabase, rememberMatches, wantItems, withTransaction } from '@app/db';
import { GRADERS, SPORTS, WANT_COPIES } from '@app/domain';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { errorBodySchema } from '../errors.ts';
import { cardInputSchema, centsSchema, idSchema, optionalLineSchema } from '../fields.ts';
import {
  addWant,
  changeWant,
  findWant,
  listMatches,
  listWants,
  noSuchWant,
  removeWant,
} from '../wants.ts';
import { listingSchema } from './listings.ts';
import type { PhotoRouteOptions } from './photos.ts';

const wantSchema = z
  .object({
    id: idSchema,
    title: z.string(),
    card: z.object({
      sport: z.enum(SPORTS),
      brand: z.string(),
      year: z.string(),
      setName: z.string(),
      insertName: z.string(),
      cardNumber: z.string(),
      variation: z.string(),
      parallel: z.string(),
      player: z.string(),
    }),
    cardId: idSchema
      .nullable()
      .describe(
        'null = this card is not in the catalog with this player. It is found as soon as someone lists it. When a ' +
          'seller has corrected the player since, your list keeps the old one until you add the card again. It ' +
          'also keeps the old name when an admin has corrected the card, and there is another one with that name',
      ),
    copy: z.enum(WANT_COPIES).describe('slab: a graded one, of grader and grade when they are set'),
    grader: z.enum(GRADERS).nullable().describe('null = every grader'),
    grade: z.string().nullable().describe('null = every grade'),
    maxPriceCents: centsSchema
      .nullable()
      .describe('null = any price, and also Ask me and what is coming soon'),
    currency: z.literal('USD'),
    offered: z
      .object({ count: z.int(), lowestPriceCents: centsSchema.nullable() })
      .describe('What fits and is for sale now: GET /wants/matches?wantId={id}'),
    createdAt: z.date(),
  })
  .meta({ id: 'Want' });

const maxPriceCents = centsSchema.min(1).nullable();
const params = z.object({ wantId: idSchema });
const tags = ['Want list'];
const account = { access: { who: 'account' } } as const;
const PRIVATE =
  'Nobody learns that a card is on your list, or what you would pay. How many people look for a card shows only from ' +
  `${businessConfig.wanted.steps[0]} on and only in steps, in GET /cards/wanted, and nobody counts what you added before we ` +
  'said so.';

/** Cards that someone looks for, and price alerts (SELL-2). */
export const wantRoutes: FastifyPluginAsyncZod<Omit<PhotoRouteOptions, 'jobs'>> = async (
  app,
  { pool, storage, reportError },
) => {
  const db = createDatabase(pool);

  /** What fits already is in the answer, and is no news later. After the want is saved: see addWant(). */
  const answerWith = async (userId: string, wantId: string) => {
    await withTransaction(pool, (tx) => rememberMatches(tx, eq(wantItems.id, wantId)));
    return findWant(db, userId, wantId);
  };

  app.get(
    '/wants',
    {
      config: account,
      schema: {
        summary: 'List the cards that you look for',
        description: `The newest first. For the next page, send "next" as "after". ${PRIVATE}`,
        tags,
        querystring: z.strictObject({
          after: z.string().max(200).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
        }),
        response: {
          200: z.object({
            wants: z.array(wantSchema),
            next: z.string().nullable(),
            count: z.int().describe('All that you have'),
            limit: z.int().describe('As many as you can have'),
          }),
        },
      },
    },
    async (req) => listWants(db, accountOf(req).id, req.query),
  );

  app.post(
    '/wants',
    {
      config: account,
      schema: {
        summary: 'Look for a card',
        description:
          'Name cardId, or type the card: it does not have to be in the catalog. With a price it is a price ' +
          'alert. You learn once of each item that fits, when it is published or gets cheap enough. ' +
          'What fits already is in "offered", and is no news. An item that was on hold or sold and is free ' +
          'again is no news either: GET /wants/matches shows it. A card that was joined to another one is saved ' +
          'as the other one, also when you type its old name and that was a mistake. A number is on your list ' +
          'with one player, the one that you named last. other_player: the catalog has another player under this ' +
          'number. Show the player in details and ask, then send that cardId, or correct the number. ' +
          'too_many_wants: there can be ' +
          `${businessConfig.wants.perPerson}, so take one away first. A ` +
          '400 for /grader is only_for_a_slab or required, for /grade not_a_grade, and for /card/year ' +
          `not_a_year. ${PRIVATE}`,
        tags,
        body: z
          .strictObject({
            cardId: idSchema.optional(),
            card: cardInputSchema
              .omit({ makerCode: true, isAutograph: true, isRookie: true })
              .optional(),
            copy: z.enum(WANT_COPIES).default('any'),
            grader: z.enum(GRADERS).optional().describe('Only with copy slab'),
            grade: optionalLineSchema(40).describe('As on the label. Only with a grader'),
            maxPriceCents: maxPriceCents.default(null).describe('null = any price'),
          })
          .refine(({ cardId, card }) => (cardId === undefined) !== (card === undefined)),
        response: {
          200: wantSchema.describe(
            'It was on your list. It has the price and the player of this request now',
          ),
          201: wantSchema,
          404: errorBodySchema.describe('There is no such card in the catalog for everyone'),
          409: errorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const { id: userId } = accountOf(req);
      const add = async () => {
        const { wantId, isNew } = await withTransaction(pool, (tx) =>
          addWant(tx, userId, req.body),
        );
        const want = await answerWith(userId, wantId);
        return want && { want, isNew };
      };
      // An admin can make its card the same as another one of this list just then. That one stays, and is found now.
      const added = (await add()) ?? (await add());
      if (added === undefined) throw noSuchWant();
      return reply.code(added.isNew ? 201 : 200).send(added.want);
    },
  );

  app.patch(
    '/wants/:wantId',
    {
      config: account,
      schema: {
        summary: 'Change the price of a card that you look for',
        description: 'Another card or another grade is a new entry.',
        tags,
        params,
        body: z.strictObject({ maxPriceCents: maxPriceCents.describe('null = any price') }),
        response: { 200: wantSchema, 404: errorBodySchema },
      },
    },
    async (req) => {
      const { id: userId } = accountOf(req);
      const { wantId } = req.params;
      await changeWant(db, userId, wantId, req.body.maxPriceCents);
      const want = await answerWith(userId, wantId);
      if (want === undefined) throw noSuchWant();
      return want;
    },
  );

  app.delete(
    '/wants/:wantId',
    {
      config: account,
      schema: {
        summary: 'Stop looking for a card',
        tags,
        params,
        response: { 204: z.null(), 404: errorBodySchema },
      },
    },
    async (req, reply) => {
      await removeWant(db, accountOf(req).id, req.params.wantId);
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/wants/matches',
    {
      config: account,
      schema: {
        summary: 'List what is for sale of what you look for',
        description:
          'As it is now, and what you could know last comes first. Not from sellers that you have blocked or ' +
          'work for, and not what is on hold. With showId it is a list to walk along: only what is at that ' +
          'show, in the order of the booths, 200 at most and without a next page.',
        tags,
        querystring: z
          .strictObject({
            wantId: idSchema.optional().describe('Only for this one'),
            showId: idSchema.optional(),
            after: z.string().max(200).optional().describe('Not with showId'),
            limit: z.coerce.number().int().min(1).max(100).default(48).describe('Not with showId'),
          })
          .refine(({ showId, after }) => showId === undefined || after === undefined),
        response: {
          200: z.object({
            matches: z.array(
              z.object({
                wantIds: z.array(idSchema).describe('Which of your wants it fits'),
                since: z
                  .date()
                  .describe(
                    'When you were told, or could find it here. Never from before the want or its price, ' +
                      'so it does not say how long the item has been listed',
                  ),
                listing: listingSchema,
              }),
            ),
            next: z.string().nullable(),
          }),
          404: errorBodySchema.describe('There is no such want of yours, or no such show'),
        },
      },
    },
    async (req) => {
      const onUnavailable = (error: unknown) => reportError(error, { requestId: req.id });
      return listMatches({ db, storage, onUnavailable }, accountOf(req).id, req.query);
    },
  );
};

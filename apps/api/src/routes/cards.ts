import { createDatabase } from '@app/db';
import { SPORTS } from '@app/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { callerOf } from '../access.ts';
import { findPublicCard, listCards } from '../public-cards.ts';
import { errorBodySchema, HttpError } from '../errors.ts';
import { cardSchema, idSchema, optionalLineSchema } from '../fields.ts';
import type { Gate } from '../limits.ts';

const tags = ['Catalog'];
const anyone = { access: { who: 'anyone' } } as const;

export const cardRoutes: FastifyPluginAsyncZod<{ pool: Pool; searches: Gate }> = async (
  app,
  { pool, searches },
) => {
  const db = createDatabase(pool);

  app.get(
    '/cards',
    {
      config: { ...anyone, limit: 'searches' },
      schema: {
        summary: 'Look up cards',
        description:
          'The words of "q" can come in any order, and the best match comes first. A grade after the name of ' +
          'its grader, such as PSA 10 or PSA NM-MT 8, and a serial number such as /99 belong to one copy, so ' +
          'they leave no card out. A card has to have all other words. The filters narrow each other and "q". ' +
          'A card that a seller typed in only shows once an item with it is published. For the next page, ' +
          'send the id of the last card as "after".',
        tags,
        querystring: z.strictObject({
          q: z.string().max(200).optional().describe('2011 topps update trout us175'),
          sport: z.enum(SPORTS).optional(),
          brand: optionalLineSchema(40),
          year: z
            .string()
            .regex(/^\d{4}(-\d{2})?$/)
            .optional(),
          setName: optionalLineSchema(80),
          cardNumber: optionalLineSchema(20),
          player: optionalLineSchema(80).describe('A part of the name'),
          makerCode: z
            .string()
            .regex(/^CMP\d{6}$/)
            .optional()
            .describe('The code on the back of a Topps card. A hint: many cards share one'),
          after: idSchema.optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
        }),
        response: {
          200: z.object({ cards: z.array(cardSchema) }),
          400: errorBodySchema,
          500: errorBodySchema,
        },
      },
    },
    async (req) => ({
      cards: await searches(callerOf(req), () => listCards(db, req.query), req.signal),
    }),
  );

  app.get(
    '/cards/:cardId',
    {
      config: anyone,
      schema: {
        summary: 'Show a card',
        description:
          'When a card was joined to another one that is the same, its id gives the other one. The id in the ' +
          'answer is then not the one that you have sent: use that of the answer from there on, also in other ' +
          'requests.',
        tags,
        params: z.object({ cardId: idSchema }),
        response: {
          200: cardSchema,
          400: errorBodySchema,
          404: errorBodySchema,
          500: errorBodySchema,
        },
      },
    },
    async (req) => {
      const card = await findPublicCard(db, req.params.cardId);
      if (card === undefined) throw new HttpError(404, 'not_found', 'There is no such card');
      return card;
    },
  );
};

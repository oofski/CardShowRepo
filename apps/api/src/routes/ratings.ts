import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { lockDeal } from '../aftercare.ts';
import { errorBodySchema } from '../errors.ts';
import { handleSchema, idSchema, textSchema } from '../fields.ts';
import { hasCollectionSchema } from '../public-collections.ts';
import { addRating, listRatings } from '../ratings.ts';
import { findSide, loadSaleDetails, saleDetailSchema } from '../sale-details.ts';
import type { MoneyRouteOptions } from './money-options.ts';

const tags = ['Ratings'];
const RATING_DAYS = businessConfig.windows.ratingMinutes / 60 / 24;

export const ratingRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async (
  app,
  { pool, storage, reportError },
) => {
  const db = createDatabase(pool);

  app.post(
    '/sales/:saleId/rating',
    {
      config: { access: { who: 'account' } },
      schema: {
        summary: 'Rate the other side of a sale',
        description:
          `After an online sale is completed, for ${RATING_DAYS} days, once for each side. It shows when both have ` +
          'rated or the time is over, and cannot be changed. The same again changes nothing and answers ' +
          '200. A 409 is one of not_online, not_completed, too_late and already_rated (perhaps by someone ' +
          'else who works for the seller). Do not offer it again after any of them, except not_completed.',
        tags,
        params: z.object({ saleId: idSchema }),
        body: z.strictObject({
          stars: z.int().min(1).max(5),
          comment: textSchema(businessConfig.ratings.commentLength)
            .optional()
            .describe(
              'Everyone can read what a buyer writes about a seller. Say so next to the field',
            ),
        }),
        response: {
          200: saleDetailSchema,
          201: saleDetailSchema,
          404: errorBodySchema,
          409: errorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const { saleId } = req.params;
      const account = accountOf(req);
      const { you } = await findSide(db, account, saleId);
      const isNew = await withTransaction(pool, async (tx) =>
        addRating(tx, await lockDeal(tx, saleId), { id: account.id, you }, req.body),
      );
      const views = {
        db,
        storage,
        onUnavailable: (error: unknown) => reportError(error, { requestId: req.id }),
      };
      return reply.code(isNew ? 201 : 200).send(await loadSaleDetails(views, account, saleId));
    },
  );

  app.get(
    '/sellers/:handle/ratings',
    {
      config: { access: { who: 'anyone' } },
      schema: {
        summary: 'Read how buyers have rated a seller',
        description:
          'Newest first. It never says who wrote one, about which card, or on which day. For the next ' +
          'page, send "next" as "after".',
        tags,
        params: z.object({ handle: handleSchema }),
        querystring: z.strictObject({
          after: idSchema.optional(),
          limit: z.coerce.number().int().min(1).max(100).default(30),
        }),
        response: {
          200: z.object({
            average: z.number().nullable().describe('With one decimal. null = nobody has rated'),
            count: z.int(),
            hasCollection: hasCollectionSchema,
            ratings: z.array(
              z.object({
                id: idSchema.describe('Only to report it. It says nothing about the sale'),
                stars: z.int(),
                comment: z.string().nullable(),
                month: z.string().describe('2026-12'),
              }),
            ),
            next: z.string().nullable(),
          }),
          404: errorBodySchema,
        },
      },
    },
    (req) => listRatings(db, req.params.handle, req.query),
  );
};

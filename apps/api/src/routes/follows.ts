import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { errorBodySchema } from '../errors.ts';
import { handleSchema, idSchema, publicSellerSchema, showSchema } from '../fields.ts';
import {
  addFollow,
  FOLLOWED,
  listFollowed,
  listFollows,
  loadFollowed,
  removeFollow,
} from '../follows.ts';
import { listingSchema } from './listings.ts';
import type { PhotoRouteOptions } from './photos.ts';

const followSchema = z
  .object({
    id: idSchema,
    itemId: idSchema.nullable(),
    sellerHandle: z.string().nullable(),
    showId: idSchema.nullable(),
  })
  .meta({ id: 'Follow' });

const tags = ['Follows'];
const account = { access: { who: 'account' } } as const;

/** Items, sellers and shows that someone follows (SELL-2). */
export const followRoutes: FastifyPluginAsyncZod<Omit<PhotoRouteOptions, 'jobs'>> = async (
  app,
  { pool, storage, reportError },
) => {
  const db = createDatabase(pool);

  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.get(
    '/follows',
    {
      config: account,
      schema: {
        summary: 'List what you follow',
        description:
          'One kind at a time, the newest first. What belongs to a seller whom you have blocked is missing. ' +
          'For the next page, send "next" as "after".',
        tags,
        querystring: z.strictObject({
          what: z.enum(FOLLOWED),
          after: z.string().max(200).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(48),
        }),
        response: {
          200: z.object({
            follows: z.array(
              z.object({
                id: idSchema,
                since: z.date(),
                itemTitle: z.string().nullable().describe('What the item was when you followed it'),
                listing: listingSchema
                  .nullable()
                  .describe('Of an item, as it is now. null = it is not for sale any more'),
                seller: publicSellerSchema.nullable(),
                show: showSchema.nullable(),
              }),
            ),
            next: z.string().nullable(),
          }),
        },
      },
    },
    async (req) => {
      const onUnavailable = (error: unknown) => reportError(error, { requestId: req.id });
      return listFollows({ db, storage, onUnavailable }, accountOf(req).id, req.query);
    },
  );

  app.get(
    '/follows/ids',
    {
      config: account,
      schema: {
        summary: 'List the ids of all that you follow',
        description:
          'Without pages, so that an app can fill the hearts in every list. To unfollow, send the id of the ' +
          'follow and not of the item.',
        tags,
        response: { 200: z.object({ follows: z.array(followSchema) }) },
      },
    },
    async (req) => ({ follows: await listFollowed(db, accountOf(req).id) }),
  );

  app.post(
    '/follows',
    {
      config: account,
      schema: {
        summary: 'Follow an item, a seller or a show',
        description:
          'Name one of the three. You learn when the item costs less than ever since you know it, once an ' +
          'hour how many new cards the seller has, and when the show moves or is cancelled. Nobody else learns ' +
          'that you follow them. own_item: it is yours, or of a seller that you work for. too_many_follows: ' +
          `there can be ${businessConfig.follows.perPerson}, so take one away first.`,
        tags,
        body: z
          .strictObject({
            itemId: idSchema.optional(),
            sellerHandle: handleSchema.optional(),
            showId: idSchema.optional(),
          })
          .refine((body) => Object.values(body).filter((one) => one !== undefined).length === 1),
        response: {
          200: followSchema.describe('You follow it already'),
          201: followSchema,
          404: errorBodySchema.describe('There is no such thing, or not everyone can see it'),
          409: errorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const { followId, isNew } = await withTransaction(pool, (tx) =>
        addFollow(tx, accountOf(req), req.body),
      );
      return reply
        .code(isNew ? 201 : 200)
        .send(await loadFollowed(db, accountOf(req).id, followId));
    },
  );

  app.delete(
    '/follows/:followId',
    {
      config: account,
      schema: {
        summary: 'Stop following',
        tags,
        params: z.object({ followId: idSchema }),
        response: { 204: z.null(), 404: errorBodySchema },
      },
    },
    async (req, reply) => {
      await removeFollow(db, accountOf(req).id, req.params.followId);
      return reply.code(204).send(null);
    },
  );
};

import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { errorBodySchema } from '../errors.ts';
import { centsSchema, handleSchema, idSchema, publicSellerSchema, showSchema } from '../fields.ts';
import {
  addFollow,
  FOLLOW_SORTS,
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

const marketSchema = z
  .object({
    copies: z
      .int()
      .describe(
        'How many copies of the same card in the same grade somebody can buy now, with this one: with a price and not on ' +
          'hold. So it can be 0, and less than asks.count of GET /cards/{id}/market',
      ),
    lowestCents: centsSchema
      .nullable()
      .describe(
        'The lowest price of these. null = there is none, or it is a card without a slab: nobody knows in which ' +
          'condition the others are',
      ),
    highestBidCents: centsSchema
      .nullable()
      .describe(
        'As of the last full hour. null = nobody bids, and always for a card without a slab',
      ),
  })
  .meta({ id: 'FollowedMarket' });

const tags = ['Follows'];
const account = { access: { who: 'account' } } as const;

/** Items, sellers and shows that someone follows (SELL-2). */
export const followRoutes: FastifyPluginAsyncZod<Omit<PhotoRouteOptions, 'jobs'>> = async (
  app,
  { pool, storage, reportError },
) => {
  const db = createDatabase(pool);

  app.get(
    '/follows',
    {
      config: account,
      schema: {
        summary: 'List what you follow',
        description:
          'One kind at a time, the newest first. What belongs to a seller whom you have blocked is missing. ' +
          'For the next page, send "next" as "after". For the first page of the app send what=items, sort=moved, ' +
          'market=true and a small limit.',
        tags,
        querystring: z
          .strictObject({
            what: z.enum(FOLLOWED),
            sort: z
              .enum(FOLLOW_SORTS)
              .default('newest')
              .describe(
                'moved: the largest change between firstPriceCents and the price now first, up or down, as a part of ' +
                  'firstPriceCents. Those without a change or without one of the two prices follow, the newest first. ' +
                  'Only with what=items and without after, and next is always null',
              ),
            market: z
              .literal('true')
              .optional()
              .describe(
                'Adds "market" to each item. Only with what=items. Leave it out where you do not show it',
              ),
            after: z.string().max(200).optional(),
            limit: z.coerce.number().int().min(1).max(100).default(48),
          })
          .refine(({ sort, after }) => sort === 'newest' || after === undefined, {
            path: ['after'],
          })
          .refine(({ what, sort }) => what === 'items' || sort === 'newest', { path: ['sort'] })
          .refine(({ what, market }) => what === 'items' || market === undefined, {
            path: ['market'],
          }),
        response: {
          200: z.object({
            follows: z.array(
              z.object({
                id: idSchema,
                since: z.date(),
                itemTitle: z.string().nullable().describe('What the item was when you followed it'),
                firstPriceCents: centsSchema
                  .nullable()
                  .describe(
                    'Of an item: what it cost when you followed it, or the first price that it got after that. It ' +
                      'never changes, so "Up from" and "Down from" compare listing.price.cents with it. null = it has ' +
                      'had no price yet, or the listing is another card or another grade than the one that you followed ' +
                      '(itemTitle), or you follow it since before version 1.16.0 and it was lost: then say nothing',
                  ),
                listing: listingSchema
                  .nullable()
                  .describe('Of an item, as it is now. null = it is not for sale any more'),
                market: marketSchema
                  .nullable()
                  .optional()
                  .describe(
                    'Only when you ask for it. null = the item is not for sale any more, so nobody can say of what it is a copy',
                  ),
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
      const { market, ...filter } = req.query;
      return listFollows({ db, storage, onUnavailable }, accountOf(req).id, {
        ...filter,
        market: market === 'true',
      });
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
          'Name one of the three. You learn when a teaser is for sale, once for each follow, when the item costs ' +
          'less than ever since you know it, once an hour how many new cards the seller has, and when the show has ' +
          'a new day or is cancelled. We tell nobody that it is you who follows them. Everybody can see how many people ' +
          `watch an item, from ${businessConfig.watchers.from} on: "watchers" of a listing. It is exact and changes once a day, so a ` +
          'seller who had few visitors on a day can guess. own_item: it is yours, or of a seller that you work for. ' +
          `too_many_follows: there can be ${businessConfig.follows.perPerson}, so take one away first.`,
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

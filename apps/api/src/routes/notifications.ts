import { businessConfig } from '@app/config';
import { createDatabase } from '@app/db';
import { DEAL_SIDES, NEWS_TARGETS } from '@app/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { idSchema } from '../fields.ts';
import { countNews, KINDS_OF_API, listNews, readNews } from '../notifications.ts';

const notificationSchema = z
  .object({
    id: idSchema,
    kind: z
      .enum(KINDS_OF_API)
      .describe(
        'item_cheaper: something you follow is cheaper, or for sale now. The text says which',
      ),
    text: z
      .string()
      .describe(
        'What has happened, in English. It has no card, amount or name, as on a locked phone. Only an admin reads the ' +
          'name of somebody who is new on their team',
      ),
    title: z
      .string()
      .nullable()
      .describe(
        'What it is about: a card, a show or a seller. null = several things, or it is not public any more',
      ),
    count: z.int().min(1).describe('How often it has happened since you have read it last'),
    as: z
      .enum(DEAL_SIDES)
      .nullable()
      .describe('Your side of the deal. seller: for sellerId. null = it is about no deal'),
    sellerId: idSchema.nullable().describe('The seller that you work for, when it is about them'),
    opens: z.object({
      what: z
        .enum(NEWS_TARGETS)
        .describe(
          'offer: GET /offers/{id}. sale: GET /sales/{id}. thread: GET /threads/{id}/messages. listing: ' +
            'GET /listings/{id}. want_matches: GET /wants/matches. seller: GET /listings?seller={id}. show: ' +
            'GET /shows/{id}. booth: GET /seller/booths. invites: GET /invites. seller_bids: GET /seller/bids. ' +
            'bids: GET /bids?tab=closed. notice: GET /me/notices',
        ),
      id: z
        .string()
        .nullable()
        .describe(
          'For a seller their handle. null = a whole list opens, or there is nothing to see any more',
        ),
    }),
    happenedAt: z.date().describe('The last time'),
    isRead: z.boolean(),
  })
  .meta({ id: 'Notification' });

const tags = ['News'];
const account = { access: { who: 'account' } } as const;

/** What someone should know, in one list. */
export const notificationRoutes: FastifyPluginAsyncZod<{ pool: Pool }> = async (app, { pool }) => {
  const db = createDatabase(pool);

  app.get(
    '/notifications',
    {
      config: account,
      schema: {
        summary: 'List your news',
        description:
          'The last thing first, about what you buy, what you sell, your want list and what you follow. ' +
          'Unread news of one kind about one thing is one row with a count. What you or your side did ' +
          'yourselves is not in it. For the next page, send "next" as "after". News is deleted after ' +
          `${businessConfig.notifications.keepDays} days.`,
        tags,
        querystring: z.strictObject({
          unread: z.literal('true').optional(),
          after: z.string().max(200).optional(),
          limit: z.coerce.number().int().min(1).max(50).default(20),
        }),
        response: {
          200: z.object({
            notifications: z.array(notificationSchema),
            next: z.string().nullable(),
          }),
        },
      },
    },
    async (req) => {
      const { unread, ...page } = req.query;
      return listNews(db, accountOf(req), { ...page, unread: unread !== undefined });
    },
  );

  app.get(
    '/notifications/count',
    {
      config: account,
      schema: {
        summary: 'Count your unread news',
        description:
          'Cheap enough to ask every half minute while the app is open, because an offer at the table lasts only ' +
          `${businessConfig.windows.boothOfferMinutes} minutes. While it is closed, see POST /me/devices.`,
        tags,
        response: {
          200: z.object({
            unread: z.int().min(0).max(100).describe('Rows of the list, and not their counts'),
            isMore: z.boolean().describe('There are more than 100'),
          }),
        },
      },
    },
    async (req) => countNews(db, accountOf(req)),
  );

  app.post(
    '/notifications/read',
    {
      config: account,
      schema: {
        summary: 'Mark news as read',
        description:
          'One of the three. seen: rows of the list with the count that you have shown, also when someone ' +
          'taps on one. A row that has got more since stays unread. about: everything about a conversation, ' +
          'sale, offer, item, show or booth, for when its page opens in another way. News of several things, ' +
          'such as "3 new offers", stays unread when one of them is opened. The id of the item takes all news ' +
          'about its offers. all: everything. What is not yours is passed over, so the answer is always the ' +
          'same.',
        tags,
        body: z.union([
          z.strictObject({
            seen: z
              .array(z.strictObject({ id: idSchema, count: z.int().min(1).max(2_147_483_647) }))
              .min(1)
              .max(100),
          }),
          z.strictObject({ about: idSchema }),
          z.strictObject({ all: z.literal(true) }),
        ]),
        response: { 204: z.null() },
      },
    },
    async (req, reply) => {
      await readNews(db, accountOf(req), req.body);
      return reply.code(204).send(null);
    },
  );
};

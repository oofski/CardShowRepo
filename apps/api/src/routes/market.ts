import { businessConfig } from '@app/config';
import { createDatabase } from '@app/db';
import { GRADERS } from '@app/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { loadComps } from '../comps.ts';
import { badQuery, errorBodySchema, HttpError } from '../errors.ts';
import { loadFeed } from '../feed.ts';
import { centsSchema, idSchema, publicSellerSchema } from '../fields.ts';
import { loadMarket } from '../market.ts';
import { findPublicBox, findPublicCard } from '../public-cards.ts';
import { loadSalesHistory, RANGES } from '../sales-history.ts';
import { readSlabQuery, slabQuerySchema } from '../slabs.ts';
import { publicBoxSchema, publicCardSchema } from './listings.ts';

const { bids, comps, feed, windows } = businessConfig;

const slabSchema = z
  .object({ grader: z.enum(GRADERS), grade: z.string() })
  .nullable()
  .describe('null = a card without a slab, whose condition nobody knows, or a box');
const totalCents = centsSchema.describe('What the buyer paid, with shipping and without tax');
const soldOn = z.iso.date().describe('The day of the payment, in UTC');
const anonymous = 'null = anonymous. Show no number or colour that would tell two of them apart';

const marketSchema = z
  .object({
    card: publicCardSchema.nullable(),
    sealedProduct: publicBoxSchema.nullable(),
    currency: z.literal('USD'),
    bidsShownAt: z
      .date()
      .describe(`Bids show as they were then. They change every ${bids.shownEveryMinutes} minutes`),
    grades: z
      .array(
        z.object({
          slab: slabSchema,
          asks: z.object({
            count: z.int().describe('Also those without a price and those on hold'),
            lowestCents: centsSchema
              .nullable()
              .describe(
                'Without those on hold. null = none of the others says a price. A teaser never does',
              ),
          }),
          bids: z.object({
            count: z.int().describe('All of them, also those that are not in highest'),
            highest: z
              .array(
                z.object({
                  amountCents: centsSchema,
                  bidder: publicSellerSchema.nullable().describe(anonymous),
                }),
              )
              .describe('The highest first, and only the first few'),
          }),
          sales: z.object({
            count: z.int().describe(`In the last ${comps.days} days`),
            lastCents: totalCents.nullable(),
            lastSoldOn: soldOn.nullable(),
            typical: z
              .object({
                lowCents: centsSchema,
                medianCents: centsSchema,
                highCents: centsSchema,
                sellers: z.int().describe('It is made of the newest sale of so many sellers'),
                since: soldOn,
              })
              .nullable()
              .describe(
                'Half of the prices are between low and high. null = too few sellers. Then show the single ' +
                  'sales of GET /cards/{id}/comps. A box has none: show lastCents, lastSoldOn and count',
              ),
          }),
        }),
      )
      .describe(
        'By grader, the best grade first, cards without a slab last. Never add up two grades',
      ),
  })
  .meta({ id: 'Market' });

const saleSchema = z.object({ slab: slabSchema, totalCents, soldOn });
const next = z.string().nullable();
const compsFields = z.object({
  card: publicCardSchema,
  currency: z.literal('USD'),
  days: z.int().describe('How far back the sales go'),
  sales: z.array(
    saleSchema.extend({ source: z.literal('own').describe('own = made in this app') }),
  ),
  count: z.int().describe(`All sales of the last ${comps.days} days, on every page`),
  next,
  elsewhere: z.object({
    words: z.string().describe('To copy, for a site without a search in its link'),
    sites: z.array(
      z.object({
        site: z.string().describe('eBay'),
        url: z.url(),
        hasSearch: z
          .boolean()
          .describe('false = the link opens the first page, and the person types the words'),
      }),
    ),
  }),
});
const compsSchema = compsFields.meta({ id: 'Comps' });
/** For an item of a seller. It can lack its name. */
export const itemCompsSchema = compsFields
  .extend({ card: publicCardSchema.nullable().describe('null = it has no name yet, or is a box') })
  .meta({ id: 'ItemComps' });

const rangeSchema = z
  .enum(RANGES)
  .describe('Whole days in UTC: 30d is today and the 29 days before. 1y is 365 days');
const day = z.iso.date();
const historySchema = z
  .object({
    card: publicCardSchema.nullable(),
    sealedProduct: publicBoxSchema.nullable(),
    currency: z.literal('USD'),
    range: rangeSchema,
    from: day.describe('The first day that counts, in UTC'),
    to: day.describe('Today, in UTC'),
    count: z.int().describe('All sales of these days, also those that are not in points'),
    highCents: centsSchema.nullable().describe('Of all of them. null = there is no sale'),
    lowCents: centsSchema.nullable(),
    last: z
      .object({ totalCents, soldOn })
      .nullable()
      .describe(
        'The highest price of the newest day with a sale, the same as the first of points. lastCents of the ' +
          'market page is the last sale by time, so it can be another price of that day: show only one of them',
      ),
    points: z
      .array(
        z.object({
          soldOn,
          totalCents,
          source: z.literal('own').describe('own = made in this app'),
        }),
      )
      .describe('The newest day first, and within a day the highest price first'),
    leftOut: z
      .int()
      .describe(
        'How many sales are not in points: the older ones, and of the oldest day in points the lowest prices',
      ),
  })
  .meta({ id: 'SalesHistory' });

const OLD_LINK =
  'The id of an old link can be that of a card that was joined to another one. The answer is then about the ' +
  'other card: use the id in "card" from there on, also in the address of your page.';

const tags = ['Market'];
const anyone = { access: { who: 'anyone' } } as const;
const pageQuery = (usual: number) => ({
  after: idSchema.optional().describe('The "next" of the page before'),
  limit: z.coerce.number().int().min(1).max(100).default(usual),
});
export const compsPageQuery = pageQuery(20);

/** What a card is worth: the page of a card or a box, comps, and the feed of sales (DEAL-3, COMP-1). */
export const marketRoutes: FastifyPluginAsyncZod<{ pool: Pool }> = async (app, { pool }) => {
  const db = createDatabase(pool);
  const findCard = async (cardId: string) => {
    const card = await findPublicCard(db, cardId);
    if (card === undefined) throw new HttpError(404, 'not_found', 'There is no such card');
    return card;
  };
  const findBox = async (boxId: string) => {
    const box = await findPublicBox(db, boxId);
    if (box === undefined) throw new HttpError(404, 'not_found', 'There is no such box');
    return box;
  };

  app.get(
    '/cards/:cardId/market',
    {
      config: anyone,
      schema: {
        summary: 'Show what is asked, bid and paid for a card',
        description:
          'By grade. A grade is only there when it has a listing, a bid or a sale, so the list can be empty. ' +
          'The copies for sale are in GET /listings with the same cardId and grade. Only sales that were made ' +
          `online and are over count, and none that was refunded. ${OLD_LINK}`,
        tags,
        params: z.object({ cardId: idSchema }),
        response: { 200: marketSchema, 404: errorBodySchema },
      },
    },
    async (req) => {
      const card = await findCard(req.params.cardId);
      return { card, sealedProduct: null, ...(await loadMarket(db, { cardId: card.id })) };
    },
  );

  app.get(
    '/boxes/:boxId/market',
    {
      config: anyone,
      schema: {
        summary: 'Show what is asked, bid and paid for a sealed box',
        description:
          'The same as for a card, with one group at most and no comps. The boxes for sale are in GET ' +
          '/listings with the same id as sealedProductId.',
        tags,
        params: z.object({ boxId: idSchema }),
        response: { 200: marketSchema, 404: errorBodySchema },
      },
    },
    async (req) => {
      const box = await findBox(req.params.boxId);
      return {
        card: null,
        sealedProduct: box,
        ...(await loadMarket(db, { sealedProductId: box.id })),
      };
    },
  );

  app.get(
    '/cards/:cardId/comps',
    {
      config: anyone,
      schema: {
        summary: 'List what a card was sold for',
        description:
          'Our own sales, the newest first, and links to other sites. We take nothing from those sites. Open a ' +
          'link in a new tab with rel="noopener noreferrer". Write "Look up sold prices" as the link and the ' +
          'name of the site next to it, because eBay does not allow its name as the link. People may have to ' +
          'sign in there. grader and grade, or raw, choose one grade. For the next page, send the same ' +
          'request with "next" as "after". When that sale is not public any more, the page is empty: start ' +
          `again. ${OLD_LINK}`,
        tags,
        params: z.object({ cardId: idSchema }),
        querystring: z.strictObject({ ...slabQuerySchema, ...compsPageQuery }),
        response: { 200: compsSchema, 404: errorBodySchema },
      },
    },
    async (req) => {
      const slab = readSlabQuery(req.query);
      return loadComps(db, await findCard(req.params.cardId), slab, req.query);
    },
  );

  app.get(
    '/cards/:cardId/sales-history',
    {
      config: anyone,
      schema: {
        summary: 'Show what a card was sold for over time',
        description:
          'For a chart. Only our own online sales of one grade: send grader and grade, or raw. One of the two ' +
          `is required. At most ${comps.historyPoints} points. There is no average, and no sale has an id or ` +
          `a time. ${OLD_LINK}`,
        tags,
        params: z.object({ cardId: idSchema }),
        querystring: z.strictObject({ range: rangeSchema, ...slabQuerySchema }),
        response: { 200: historySchema, 404: errorBodySchema },
      },
    },
    async (req) => {
      const slab = readSlabQuery(req.query);
      if (slab === undefined) throw badQuery('/grader', 'required');
      const card = await findCard(req.params.cardId);
      const history = await loadSalesHistory(db, { cardId: card.id, slab }, req.query.range);
      return { card, sealedProduct: null, ...history };
    },
  );

  app.get(
    '/boxes/:boxId/sales-history',
    {
      config: anyone,
      schema: {
        summary: 'Show what a sealed box was sold for over time',
        description: 'The same as for a card, without a grade.',
        tags,
        params: z.object({ boxId: idSchema }),
        querystring: z.strictObject({ range: rangeSchema }),
        response: { 200: historySchema, 404: errorBodySchema },
      },
    },
    async (req) => {
      const box = await findBox(req.params.boxId);
      const history = await loadSalesHistory(db, { sealedProductId: box.id }, req.query.range);
      return { card: null, sealedProduct: box, ...history };
    },
  );

  app.get(
    '/feed',
    {
      config: anyone,
      schema: {
        summary: 'List what was sold online',
        description:
          `A sale shows once it is completed, about ${windows.inspectionMinutes / 60} hours after the card ` +
          'has arrived. It is gone at once when the money went back. The days can jump, because the order is ' +
          'that of the completion. It never says who sold it. For the next page, send "next" as "after". When ' +
          'that sale is not public any more, the page is empty: start again.',
        tags,
        querystring: z.strictObject(pageQuery(30)),
        response: {
          200: z
            .object({
              sales: z.array(
                saleSchema.extend({
                  card: publicCardSchema.nullable(),
                  sealedProduct: publicBoxSchema.nullable(),
                  currency: z.literal('USD'),
                  buyer: publicSellerSchema.nullable().describe(anonymous),
                  earlierCents: totalCents
                    .nullable()
                    .describe(
                      'What was paid the time before for the same card in the same grade, or for the same box. It ' +
                        'need not be in this list. null = there is no such sale, or it is a card without a slab',
                    ),
                }),
              ),
              next,
              showBar: z
                .boolean()
                .describe(
                  `Whether enough was sold for the bar on All cards: ${feed.bar.fromSales} sales in ` +
                    `${feed.bar.days} days, today and the days before in UTC, by the payment`,
                ),
            })
            .meta({ id: 'Feed' }),
        },
      },
    },
    (req) => loadFeed(db, req.query),
  );
};

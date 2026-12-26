import { createDatabase } from '@app/db';
import { GRADERS, PHOTO_KINDS, SPORTS } from '@app/domain';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { callerOf } from '../access.ts';
import { errorBodySchema } from '../errors.ts';
import {
  cardSchema,
  centsSchema,
  handleSchema,
  idSchema,
  publicSellerSchema,
  sealedProductSchema,
} from '../fields.ts';
import type { Gate } from '../limits.ts';
import { findListings, LISTING_SORTS, rememberKnownWords } from '../listing-search.ts';
import { loadListing, loadTiles } from '../listings.ts';
import { loadPublicPhotos } from '../photos.ts';
import { ratingSummarySchema } from '../ratings.ts';
import { slabQuerySchema } from '../slabs.ts';
import type { PhotoRouteOptions } from './photos.ts';

const links = { large: z.string(), thumbnail: z.string() };
const slab = z.object({ grader: z.enum(GRADERS), grade: z.string().nullable() });

// What stands here is public. AGENTS.md section 9 lists what never is.
export const publicCardSchema = cardSchema.omit({ makerCode: true, source: true });
export const publicBoxSchema = sealedProductSchema.omit({ source: true });
export const listingSchema = z
  .object({
    id: idSchema,
    visibility: z
      .enum(['teaser', 'next_show', 'live'])
      .describe('teaser: coming soon. next_show: at the next show of the seller'),
    card: publicCardSchema.nullable(),
    sealedProduct: publicBoxSchema.nullable(),
    slab: slab.nullable().describe('null = not graded'),
    serial: z.string().nullable().describe('12/99, or /99'),
    price: z.object({
      state: z.enum(['amount', 'ask', 'coming_soon']).describe('A teaser is always coming_soon'),
      cents: centsSchema.nullable(),
    }),
    currency: z.literal('USD'),
    ships: z.boolean().describe('Sold online too, and not only at the booth'),
    isOnHold: z.boolean().describe('Another buyer has it reserved'),
    seller: publicSellerSchema,
    booths: z
      .array(
        z.object({
          id: idSchema,
          tableNumber: z.string().nullable().describe('null = not known yet'),
          isConfirmed: z.boolean().describe('false = only the seller says so'),
          show: z.object({
            id: idSchema,
            name: z.string(),
            startsAt: z.date(),
            endsAt: z.date(),
            timeZone: z.string().describe('America/Chicago'),
          }),
        }),
      )
      .describe(
        'Where it is or will be, the next show first. A next_show item only has several when these shows ' +
          'overlap, and then only the seller knows where it is',
      ),
    photo: z.object(links).nullable().describe('The front. The links work for an hour'),
  })
  .meta({ id: 'Listing' });

const listingPageSchema = listingSchema
  .extend({
    slab: slab.extend({ certNumber: z.string().nullable() }).nullable(),
    seller: publicSellerSchema.extend({
      rating: ratingSummarySchema
        .nullable()
        .describe('By buyers, after online sales. null = nobody has rated this seller yet'),
    }),
    photos: z.array(z.object({ kind: z.enum(PHOTO_KINDS), ...links })),
  })
  .meta({ id: 'ListingPage' });

const flag = z.literal('true').optional();
// Not z.coerce, because that takes an empty field of a form for 0.
const cents = z
  .preprocess((text) => (/^\d+$/.test(String(text)) ? Number(text) : text), centsSchema)
  .optional();
const year = z.coerce.number().int().min(1000).max(2999).optional();

const tags = ['Listings'];
const anyone = { access: { who: 'anyone' } } as const;

interface ListingRouteOptions extends Omit<PhotoRouteOptions, 'jobs'> {
  searches: Gate;
}

export const listingRoutes: FastifyPluginAsyncZod<ListingRouteOptions> = async (
  app,
  { pool, storage, reportError, searches },
) => {
  const db = createDatabase(pool);
  const knownWords = rememberKnownWords(db);
  const reportFor = (req: FastifyRequest) => (error: unknown) =>
    reportError(error, { requestId: req.id });

  app.get(
    '/listings',
    {
      config: { ...anyone, limit: 'searches' },
      schema: {
        summary: 'Search what is for sale',
        description:
          'The filters narrow each other. A filter for the price leaves out what has none. When nothing ' +
          'fits because of a typing mistake, this answers for the corrected words, and corrections says ' +
          'so. With cardId or sealedProductId it has the copies behind the numbers of GET ' +
          '/cards/{id}/market and GET /boxes/{id}/market. The cardId of an old link can be that of a card ' +
          'that was joined to another one. It finds the copies of the other card, and each has the id of ' +
          'that one: use it from there on. grader, grade and raw need a cardId. For the next page, send ' +
          'the same request with "next" as "after".',
        tags,
        querystring: z.strictObject({
          q: z.string().max(200).optional().describe('ohtani chrome refractor psa 10'),
          cardId: idSchema.optional(),
          sealedProductId: idSchema.optional(),
          ...slabQuerySchema,
          sport: z.enum(SPORTS).optional(),
          graded: flag,
          autograph: flag,
          rookie: flag,
          ships: flag.describe('Ships to me'),
          priced: flag.describe('Buy now'),
          minPriceCents: cents,
          maxPriceCents: cents,
          minYear: year,
          maxYear: year,
          seller: handleSchema.optional(),
          showId: idSchema.optional(),
          boothId: idSchema.optional(),
          sort: z
            .enum(LISTING_SORTS)
            .default('recommended')
            .describe('What has no price comes last in both orders by price'),
          after: z.string().max(200).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(48),
        }),
        response: {
          200: z.object({
            listings: z.array(listingSchema),
            total: z.object({
              count: z.int(),
              isMore: z.boolean().describe('There are more than count'),
            }),
            corrections: z
              .array(z.object({ typed: z.string(), used: z.array(z.string()) }))
              .describe('Nothing for otani. Showing ohtani'),
            next: z.string().nullable(),
          }),
          400: errorBodySchema,
          500: errorBodySchema,
        },
      },
    },
    async (req) => {
      const { itemIds, ...found } = await searches(
        callerOf(req),
        () => findListings(db, knownWords, req.query),
        req.signal,
      );
      const listings = await loadTiles({ db, storage, onUnavailable: reportFor(req) }, itemIds);
      return { ...found, listings };
    },
  );

  app.get(
    '/listings/:itemId',
    {
      config: anyone,
      schema: {
        summary: 'Show a listing',
        tags,
        params: z.object({ itemId: idSchema }),
        response: {
          200: listingPageSchema,
          400: errorBodySchema,
          404: errorBodySchema,
          500: errorBodySchema,
        },
      },
    },
    async (req) => {
      const listing = await loadListing(db, req.params.itemId);
      const wanted = { itemIds: [listing.id] };
      const photos = await loadPublicPhotos(db, storage, wanted, reportFor(req));
      return { ...listing, photo: photos.find(({ kind }) => kind === 'front') ?? null, photos };
    },
  );
};

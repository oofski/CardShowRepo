import { createDatabase } from '@app/db';
import { GRADERS, PHOTO_KINDS, SPORTS } from '@app/domain';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { errorBodySchema } from '../errors.ts';
import {
  cardSchema,
  centsSchema,
  handleSchema,
  publicSellerSchema,
  sealedProductSchema,
} from '../fields.ts';
import { findListings, LISTING_SORTS, rememberKnownWords } from '../listing-search.ts';
import { loadListing, loadListings } from '../listings.ts';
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
    id: z.uuid(),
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
          id: z.uuid(),
          tableNumber: z.string().nullable().describe('null = not known yet'),
          isConfirmed: z.boolean().describe('false = only the seller says so'),
          show: z.object({
            id: z.uuid(),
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

export const listingRoutes: FastifyPluginAsyncZod<Omit<PhotoRouteOptions, 'jobs'>> = async (
  app,
  { pool, storage, reportError },
) => {
  const db = createDatabase(pool);
  const knownWords = rememberKnownWords(db);
  const loadPhotos = (req: FastifyRequest, wanted: Parameters<typeof loadPublicPhotos>[2]) =>
    loadPublicPhotos(db, storage, wanted, (error) => reportError(error, { requestId: req.id }));

  // A copy must not show an item that was taken down, or announce a show that is over.
  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.get(
    '/listings',
    {
      config: anyone,
      schema: {
        summary: 'Search what is for sale',
        description:
          'The filters narrow each other. A filter for the price leaves out what has none. When nothing ' +
          'fits because of a typing mistake, this answers for the corrected words, and corrections says ' +
          'so. With cardId or sealedProductId it has the copies behind the numbers of GET ' +
          '/cards/{id}/market and GET /boxes/{id}/market. grader, grade and raw need a cardId. For the ' +
          'next page, send the same request with "next" as "after".',
        tags,
        querystring: z.strictObject({
          q: z.string().max(200).optional().describe('ohtani chrome refractor psa 10'),
          cardId: z.uuid().optional(),
          sealedProductId: z.uuid().optional(),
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
          showId: z.uuid().optional(),
          boothId: z.uuid().optional(),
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
      const { itemIds, ...found } = await findListings(db, knownWords, req.query);
      const tiles = await loadListings(db, itemIds);
      const shown = tiles.map((tile) => tile.id);
      const fronts = await loadPhotos(req, { itemIds: shown, kinds: ['front'] });
      const listings = tiles.map((tile) => ({
        ...tile,
        photo: fronts.find((photo) => photo.itemId === tile.id) ?? null,
      }));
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
        params: z.object({ itemId: z.uuid().toLowerCase() }),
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
      const photos = await loadPhotos(req, { itemIds: [listing.id] });
      return { ...listing, photo: photos.find(({ kind }) => kind === 'front') ?? null, photos };
    },
  );
};

import { businessConfig } from '@app/config';
import { createDatabase, items, withTransaction } from '@app/db';
import { PHOTO_KINDS } from '@app/domain';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { isKept } from '../collection-room.ts';
import { errorBodySchema } from '../errors.ts';
import { handleSchema, idSchema, publicSellerSchema } from '../fields.ts';
import { listItems, loadItem, withPhotos } from '../items.ts';
import {
  addToCollection,
  collectionIdOf,
  setCardTakesOffers,
  setShown,
  setTakesOffers,
  viewOwn,
} from '../own-collection.ts';
import { cutSchema, LINK_TIME } from '../photo-links.ts';
import { loadCollection } from '../public-collections.ts';
import { itemSchema, productInput } from './items.ts';
import { listingSchema, publicBoxSchema, publicCardSchema } from './listings.ts';
import { ownCollectionSchema, takesOffersSchema } from './me.ts';
import type { MoneyRouteOptions } from './money-options.ts';

const { cards: most } = businessConfig.collections;
const tags = ['Collections'];
const account = { access: { who: 'account' } } as const;
/** As for selling: what somebody shows to everybody is from a person whom we can reach. */
const confirmed = { access: { who: 'account', minLevel: 1 } } as const;

// What stands here is public. AGENTS.md section 9 lists what never is.
const collectionSchema = z
  .object({
    owner: publicSellerSchema,
    total: z.int(),
    cards: z.array(
      z
        .object({
          id: idSchema.describe('To report it: itemId in POST /reports'),
          card: publicCardSchema.omit({ id: true }).nullable(),
          sealedProduct: publicBoxSchema.omit({ id: true, upc: true }).nullable(),
          slab: listingSchema.shape.slab,
          serial: z.string().nullable().describe('12/99, or /99'),
          photos: z
            .array(
              z.object({
                kind: z.enum(PHOTO_KINDS),
                large: z.string(),
                thumbnail: z.string(),
                cut: cutSchema,
              }),
            )
            .describe(`The front and the back. ${LINK_TIME}`),
          listingId: idSchema
            .nullable()
            .describe('It is for sale too: GET /listings/{itemId}. null = it is only shown here'),
          takesOffers: z
            .boolean()
            .describe(
              'Somebody can make an offer for it although it is not for sale: POST /items/{itemId}/offers with ' +
                'inCollection. false says nothing about why, so do not guess',
            ),
        })
        .meta({ id: 'CollectionCard' }),
    ),
    next: z.string().nullable(),
  })
  .meta({ id: 'Collection' });

/** Cards that people keep and show. They have no price here, and people can make an offer for one (D57). */
export const collectionRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async (
  app,
  { pool, storage, payments, reportError },
) => {
  const db = createDatabase(pool);
  const reportFor = (req: FastifyRequest) => (error: unknown) =>
    reportError(error, { requestId: req.id });

  app.get(
    '/collections/:handle',
    {
      config: { access: { who: 'anyone' } },
      schema: {
        summary: 'Show the collection of somebody',
        description:
          'What somebody shows to everybody, the newest first. It never has the number of a slab, a price or ' +
          'a date. The same 404 for a name that nobody has, for somebody who does not show theirs, and for one ' +
          'that is gone. For the next page, send "next" as "after". When that card is not in it any more, the ' +
          'page is empty: start again.',
        tags,
        params: z.object({ handle: handleSchema }),
        querystring: z.strictObject({
          after: idSchema.optional().describe('The "next" of the page before'),
          limit: z.coerce.number().int().min(1).max(100).default(48),
        }),
        response: { 200: collectionSchema, 404: errorBodySchema },
      },
    },
    (req) =>
      loadCollection({ db, storage, onUnavailable: reportFor(req) }, req.params.handle, req.query),
  );

  app.get(
    '/me/collection',
    {
      config: account,
      schema: {
        summary: 'Show the own collection',
        description:
          'As its owner sees it, the newest first, also while nobody else can. A card that we have taken down ' +
          'is in it with its "removal", and one without a name stays hidden from others until it has one. What ' +
          'was sold is gone. Each card is an item: correct, photograph and delete it with /items/{itemId}. For ' +
          'the next page, send "next" as "after".',
        tags,
        querystring: z.strictObject({
          after: z.string().max(100).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(48),
        }),
        response: {
          200: z.object({
            isShown: z.boolean(),
            count: z.int(),
            takesOffers: takesOffersSchema,
            cards: z.array(itemSchema),
            next: z.string().nullable(),
          }),
        },
      },
    },
    async (req) => {
      const me = accountOf(req);
      const isShown = me.user.collectionShownAt !== null;
      const takesOffers = me.user.collectionOffersOffAt === null;
      const sellerId = collectionIdOf(me);
      if (sellerId === undefined) return { isShown, takesOffers, count: 0, cards: [], next: null };
      const filter = { sellerId, isSold: false, inCollection: true, ...req.query };
      const { items: page, next } = await listItems(db, filter, true);
      const [count, cards] = [
        await db.$count(items, isKept(sellerId)),
        await withPhotos(db, storage, page, reportFor(req)),
      ];
      return { isShown, takesOffers, count, cards, next };
    },
  );

  app.post(
    '/me/collection',
    {
      config: confirmed,
      schema: {
        summary: 'Add a card to the own collection',
        description:
          'The collection begins with the first one, and needs no shop. The card is private until the person ' +
          'shows the whole collection. In a shop it is an item like the others too, for its owner. Name what it ' +
          'is as in POST /items. An app that was offline can send a clientId of its own: the same one again adds ' +
          `nothing and answers 200. A 409 is collection_full (${most} cards at most), removed (we have taken down ` +
          'another card of theirs with this certificate: its id is in details, as in PATCH /items/{itemId}) or ' +
          'catalog_conflict (as in POST /items).',
        tags,
        body: z.strictObject({ clientId: idSchema.optional(), ...productInput }),
        response: { 200: itemSchema, 201: itemSchema, 409: errorBodySchema },
      },
    },
    async (req, reply) => {
      const input = { ...req.body, ships: payments.isOn }; // for the day when they sell it
      const { itemId, isNew } = await withTransaction(pool, (tx) =>
        addToCollection(tx, accountOf(req), input),
      );
      return reply.code(isNew ? 201 : 200).send(await showCard(req, itemId));
    },
  );
  /** As its owner sees it. */
  async function showCard(req: FastifyRequest, itemId: string) {
    const views = [await loadItem(db, itemId, true)];
    const [card] = await withPhotos(db, storage, views, reportFor(req));
    if (card === undefined) throw new Error('The card is not there');
    return card;
  }

  app.patch(
    '/me/collection',
    {
      config: account,
      schema: {
        summary: 'Take offers for the own collection, or none',
        description:
          'For all cards that are only shown there. It is on until the person switches it off. Then open offers for ' +
          'these cards end at once, and a hold goes on. Nobody else learns that there was an offer. The same again ' +
          'changes nothing. null = the collection has not begun, and the choice counts from its first card.',
        tags,
        body: z.strictObject({ takesOffers: z.boolean() }),
        response: { 200: ownCollectionSchema.nullable() },
      },
    },
    async (req) => {
      const me = accountOf(req);
      const { takesOffers } = req.body;
      const user = await withTransaction(pool, (tx) => setTakesOffers(tx, me, takesOffers));
      return viewOwn(db, collectionIdOf(me), user);
    },
  );

  app.patch(
    '/me/collection/cards/:itemId',
    {
      config: account,
      schema: {
        summary: 'Take offers for one card of the own collection, or none',
        description:
          'As PATCH /me/collection, for one card. It is no new version of the item. A 404 is for whatever is not in ' +
          'the own collection: only its owner decides this, and not those who work in their shop.',
        tags,
        params: z.object({ itemId: idSchema }),
        body: z.strictObject({ takesOffers: z.boolean() }),
        response: { 200: itemSchema, 404: errorBodySchema },
      },
    },
    async (req) => {
      const { itemId } = req.params;
      const { takesOffers } = req.body;
      await withTransaction(pool, (tx) =>
        setCardTakesOffers(tx, accountOf(req), itemId, takesOffers),
      );
      return showCard(req, itemId);
    },
  );

  app.post(
    '/me/collection/show',
    {
      config: confirmed,
      schema: {
        summary: 'Show the own collection to everybody',
        description:
          'All of it, at GET /collections/{handle}: the name and the handle of the person, and of each card what ' +
          'it is, its grade, its serial number and the pictures of its front and back. People can make offers for its ' +
          'cards, unless takesOffers is false. Say all that before they do ' +
          'it, and that a picture of a slab has the number on its label. The same again changes nothing. A 409 ' +
          'is collection_empty: they have to add a card first.',
        tags,
        response: { 200: ownCollectionSchema.nullable(), 409: errorBodySchema },
      },
    },
    (req) => change(req, true),
  );

  app.post(
    '/me/collection/hide',
    {
      config: account,
      schema: {
        summary: 'Hide the own collection from everybody else',
        description:
          'At once: its page is gone with the next request, and open offers for cards that were only shown there end. ' +
          'The cards stay as they are, and what is for sale stays for sale. The same again changes nothing.',
        tags,
        response: { 200: ownCollectionSchema.nullable() },
      },
    },
    (req) => change(req, false),
  );

  async function change(req: FastifyRequest, isShown: boolean) {
    const me = accountOf(req);
    const user = await withTransaction(pool, (tx) => setShown(tx, me, isShown));
    return viewOwn(db, collectionIdOf(me), user);
  }
};

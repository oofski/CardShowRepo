import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import { GRADERS, REPORT_REASONS, SALE_STATES, VISIBILITIES } from '@app/domain';
import type { GraderProvider } from '@app/providers';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf, membershipOf } from '../access.ts';
import type { Membership } from '../accounts.ts';
import { checkCert } from '../cert-check.ts';
import { loadItemComps } from '../comps.ts';
import { errorBodySchema, HttpError } from '../errors.ts';
import {
  cardInputSchema,
  cardSchema,
  centsSchema,
  idSchema,
  sealedProductInputSchema,
  sealedProductSchema,
  slabInputSchema,
  watchersSchema,
} from '../fields.ts';
import {
  addItem,
  changeItem,
  deleteItem,
  ITEM_FLAGS,
  listItems,
  type ItemView,
  loadItem,
  membershipForItem,
  noSuchItem,
  setVisibility,
  withPhotos,
} from '../items.ts';
import { refillInWords } from '../openapi.ts';
import { compsPageQuery, itemCompsSchema } from './market.ts';
import type { MoneyRouteOptions } from './money-options.ts';
import { photoSchema } from './photos.ts';

const visibility = z
  .enum(VISIBILITIES)
  .describe('private: only the seller sees it. Everything else is published');

export const certCheckSchema = z
  .enum(['not_checked', 'found', 'not_found', 'inactive'])
  .describe(
    'What the grader says about the number. found does not prove that the slab is real, because fakes ' +
      'copy real numbers. inactive: the grader has withdrawn it. Nothing is checked at the moment',
  );

export const itemSchema = z
  .object({
    id: idSchema,
    sellerId: idSchema,
    card: cardSchema.nullable(),
    sealedProduct: sealedProductSchema.nullable(),
    slab: z
      .object({
        grader: z.enum(GRADERS),
        certNumber: z.string().nullable(),
        grade: z.string().nullable(),
        check: certCheckSchema,
      })
      .nullable(),
    serial: z.string().nullable(),
    priceCents: centsSchema.nullable().describe('null = "Ask me"'),
    costCents: centsSchema
      .nullable()
      .optional()
      .describe('Only for the owner of the seller account'),
    currency: z.literal('USD'),
    visibility,
    saleState: z.enum(SALE_STATES),
    ships: z.boolean().describe('Sold online too, and not only at the booth'),
    inCollection: z
      .boolean()
      .describe(
        'Its owner has it in their collection. Everybody sees it there while they show that, also when it is private',
      ),
    isShownInCollection: z
      .boolean()
      .describe(
        'Everybody sees it in the collection of its owner now: GET /collections/{handle}. So also a private item is ' +
          'only as private as that. Say it to whoever takes one down, and to staff too',
      ),
    takesCollectionOffers: z
      .boolean()
      .describe(
        'The owner takes offers for it while it is only shown in the collection. Whether they take any at all is ' +
          'collection.takesOffers in GET /me',
      ),
    handedOverOfferId: idSchema
      .nullable()
      .describe(
        'Not null when it was only shown and its owner has said that somebody has it, after this offer: ' +
          'POST /reservations/{id}/done. Then there is no sale of it',
      ),
    photos: z.array(photoSchema),
    flags: z
      .array(z.enum(ITEM_FLAGS))
      .describe(
        'Something to look at. duplicate_cert: the certificate is also on another item. grade_differs: ' +
          'the grader knows it with another grade. photo_differs: a photo shows another certificate',
      ),
    removal: z
      .object({
        noticeId: idSchema,
        reason: z.enum(REPORT_REASONS),
        note: z.string().describe('From us, as plain text'),
        at: z.date(),
        canAnswer: z
          .boolean()
          .describe('Only the owner can, and once: POST /me/notices/{noticeId}/answer'),
      })
      .nullable()
      .describe(
        'We have taken it down. It stays private and cannot be deleted, but it can be corrected',
      ),
    watchers: watchersSchema,
    version: z.int(),
    createdAt: z.date(),
    updatedAt: z.date(),
  })
  .meta({ id: 'Item' });

const certAnswerSchema = z.object({
  grader: z.enum(GRADERS),
  certNumber: z.string(),
  status: certCheckSchema
    .exclude(['not_checked'])
    .describe(
      'found does not prove that the slab is real, because fakes copy real numbers: say so with each answer. ' +
        'inactive: the grader has withdrawn it',
    ),
  grade: z
    .string()
    .nullable()
    .describe('What the grader says, in the words of our own list when we can read it'),
  gradeFits: z
    .boolean()
    .nullable()
    .describe('Whether that is the saved grade. null = we cannot say, so let the person compare'),
});

const sellerId = idSchema
  .optional()
  .describe('Required for someone who belongs to several sellers');
export const productInput = {
  cardId: idSchema
    .optional()
    .describe(
      'When this card was joined to another one, the item gets the other one: see card.id in the answer',
    ),
  card: cardInputSchema.optional(),
  sealedProductId: idSchema.optional(),
  sealedProduct: sealedProductInputSchema.optional(),
  slab: slabInputSchema.nullable().optional(),
  serial: z.string().max(20).nullable().optional().describe('12/99, or /99'),
};
const terms = {
  priceCents: centsSchema.nullable().optional().describe('null = "Ask me"'),
  costCents: centsSchema
    .nullable()
    .optional()
    .describe(
      'Only the owner can set and see it. From the staff it is refused with 403 owner_only',
    ),
  ships: z
    .boolean()
    .optional()
    .describe('A new item ships when this is left out, unless payments are off (GET /settings)'),
};
const params = z.object({ itemId: idSchema });
const tags = ['Inventory'];
const OWNER_ONLY = 'A 403 is also owner_only: whoever works there cannot send costCents.';
const member = { access: { who: 'seller_member', minLevel: 1 } } as const;
/** Also for somebody without a shop, and the cards of their own collection. */
const itemOwner = {
  access: { who: 'seller_member', minLevel: 1, evenCollector: true },
} as const;
const ALSO_COLLECTORS =
  'Also for the cards of the own collection, when somebody has no shop: see POST /me/collection.';

interface ItemRouteOptions extends MoneyRouteOptions {
  graders: readonly GraderProvider[];
}

export const itemRoutes: FastifyPluginAsyncZod<ItemRouteOptions> = async (
  app,
  { pool, storage, jobs, payments, graders, reportError },
) => {
  const db = createDatabase(pool);

  const look = (req: FastifyRequest, view: ItemView[]) =>
    withPhotos(db, storage, view, (error) => reportError(error, { requestId: req.id }));
  async function show(req: FastifyRequest, itemId: string, role: Membership['role']) {
    const [item] = await look(req, [await loadItem(db, itemId, role === 'owner')]);
    if (item === undefined) throw noSuchItem();
    return item;
  }

  app.post(
    '/items',
    {
      config: member,
      schema: {
        summary: 'Add an item',
        description:
          'Name what it is with one of cardId, card, sealedProductId and sealedProduct. A slab with its ' +
          'certificate number can be saved before its card is known. The item is private until it is published. An app that was ' +
          'offline can send a clientId of its own: the same one again adds nothing and answers 200. The item has ' +
          'an id of its own, which is not the clientId. Take it from the answer. A 409 is ' +
          'catalog_conflict: the catalog has another player or box under this number, and details have its id. ' +
          `Ask the person whether it is that one, and send the id, or else a variation. ${OWNER_ONLY}`,
        tags,
        body: z.strictObject({
          clientId: idSchema.optional(),
          sellerId,
          ...productInput,
          ...terms,
        }),
        response: {
          200: itemSchema,
          201: itemSchema,
          404: errorBodySchema,
          409: errorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const { sellerId: wanted, ...input } = req.body;
      const { sellerId: id, role } = membershipOf(req, wanted);
      refuseCostFromStaff(role, input.costCents);
      const author = { sellerId: id, userId: accountOf(req).id };
      // While nobody can pay online, an item that ships could not be published.
      const item = { ...input, ships: input.ships ?? payments.isOn };
      const { itemId, isNew } = await withTransaction(pool, (tx) => addItem(tx, author, item));
      return reply.code(isNew ? 201 : 200).send(await show(req, itemId, role));
    },
  );

  app.get(
    '/items',
    {
      config: member,
      schema: {
        summary: 'List the inventory',
        description: 'Newest first. For the next page, send "next" as "after".',
        tags,
        querystring: z.strictObject({
          sellerId,
          visibility: visibility.optional(),
          isSold: z
            .enum(['true', 'false'])
            .transform((text) => text === 'true')
            .optional()
            .describe('Without it the list has the sold items too. false = what is left'),
          after: z.string().max(100).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
        }),
        response: {
          200: z.object({ items: z.array(itemSchema), next: z.string().nullable() }),
          404: errorBodySchema,
        },
      },
    },
    async (req) => {
      const { sellerId: wanted, ...filter } = req.query;
      const { sellerId: id, role } = membershipOf(req, wanted);
      const page = await listItems(db, { sellerId: id, ...filter }, role === 'owner');
      return { ...page, items: await look(req, page.items) };
    },
  );

  app.get(
    '/items/:itemId',
    {
      config: itemOwner,
      schema: {
        summary: 'Show an item',
        description: ALSO_COLLECTORS,
        tags,
        params,
        response: { 200: itemSchema, 404: errorBodySchema },
      },
    },
    async (req) => {
      const { role } = await membershipForItem(db, req, req.params.itemId);
      return show(req, req.params.itemId, role);
    },
  );

  app.get(
    '/items/:itemId/comps',
    {
      config: itemOwner,
      schema: {
        summary: 'List what the card of an item was sold for',
        description:
          'The same as GET /cards/{cardId}/comps, and also while only the seller sees the item. The card and ' +
          'the grade are those that are saved: a raw card counts only raw ones, and a slab only those with its ' +
          'grade. There are no sales for an item without a name, for a box, and for a slab as long as its grade ' +
          `is not saved. The first two have no sites either. ${ALSO_COLLECTORS}`,
        tags,
        params,
        querystring: z.strictObject(compsPageQuery),
        response: { 200: itemCompsSchema, 404: errorBodySchema },
      },
    },
    async (req) => {
      const { itemId } = req.params;
      await membershipForItem(db, req, itemId);
      const comps = await loadItemComps(db, itemId, req.query);
      if (comps === undefined) throw noSuchItem();
      return comps;
    },
  );

  app.post(
    '/items/:itemId/cert-check',
    {
      config: { ...member, limit: 'graderChecks' },
      schema: {
        summary: 'Ask the grader about the number of an own slab',
        description:
          'Once, about the grader and the number that are saved. We keep nothing of the answer, so show it, and do not ' +
          `save it either. ${businessConfig.certLookupsPerDay} a day of each grader for all sellers together, also when ` +
          `no answer came. Each person has ${refillInWords(businessConfig.limits.routes.graderChecks)}, and a request ` +
          'that we refuse with 409 counts too. So send it only after a tap, and never again by itself. A 409 is one of ' +
          'check_off (this grader is not in graderChecks of GET /settings), no_number (no slab or no number is saved) ' +
          'and check_limit (all of today are used). With 503 grader_unavailable the grader does not answer. With 503 ' +
          'unavailable we have not asked it.',
        tags,
        params,
        response: { 200: certAnswerSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { itemId } = req.params;
      await membershipForItem(db, req, itemId);
      return checkCert(db, graders, itemId);
    },
  );

  app.patch(
    '/items/:itemId',
    {
      config: itemOwner,
      schema: {
        summary: 'Change, publish or take down an item',
        description:
          'Send the version that you have seen. Fields that you leave out stay as they are. The slab ' +
          'is replaced as a whole, and null takes it away. A reserved or sold item can only get a cost. A 409 ' +
          'is one of version_conflict (load it again and ask the person), catalog_conflict (the ids of what the ' +
          'catalog has are in details), not_available (reserved or sold), plan_limit, and what the item lacks for its ' +
          'visibility: not_identified, payments_off (nobody can pay online at the moment: send ships=false with it), ' +
          'photo_required, payouts_required. removed: we have taken it down, so show its "removal". With details, ' +
          '/itemId is another item of this seller with the same certificate that we have taken down: load that one, ' +
          'and show its "removal". The same with inCollection, and for the slab of an item that is in the ' +
          'collection. collection_full: with inCollection, their collection has as many cards as it can ' +
          'have. not_a_shop: somebody without a shop wants to put it up for sale, so offer them to open one. Or ' +
          'they want to take it out of their collection: without a shop it would be nowhere, so delete it. Only one ' +
          'that somebody has made an offer for can be taken out, because it cannot be deleted. A ' +
          '403 is also owner_only: whoever works there can send neither costCents nor inCollection, because the ' +
          `collection is that of the owner. ${ALSO_COLLECTORS}`,
        tags,
        params,
        body: z.strictObject({
          version: z.int().positive(),
          ...productInput,
          ...terms,
          visibility: visibility.optional(),
          inCollection: z
            .boolean()
            .optional()
            .describe('Only the owner can change it, also for a reserved item'),
        }),
        response: { 200: itemSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { itemId } = req.params;
      const { sellerId: id, role } = await membershipForItem(db, req, itemId);
      refuseCostFromStaff(role, req.body.costCents);
      if (role !== 'owner' && req.body.inCollection !== undefined) {
        throw new HttpError(
          403,
          'owner_only',
          'Only the owner decides what is in their collection',
        );
      }
      const author = { sellerId: id, userId: accountOf(req).id };
      await withTransaction(pool, (tx) =>
        changeItem(tx, { jobs, payments }, author, itemId, req.body),
      );
      return show(req, itemId, role);
    },
  );

  app.delete(
    '/items/:itemId',
    {
      config: itemOwner,
      schema: {
        summary: 'Delete an item',
        description:
          'Not possible once it is reserved or sold (not_available), nor once someone has made an offer for ' +
          'it, also when that offer is closed (has_offers). Take it down instead, or without a shop out of the ' +
          'collection: PATCH with inCollection=false. An item that we have taken down ' +
          `stays too (removed). ${ALSO_COLLECTORS}`,
        tags,
        params,
        response: { 204: z.null(), 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req, reply) => {
      await membershipForItem(db, req, req.params.itemId);
      await withTransaction(pool, (tx) =>
        deleteItem(tx, jobs, accountOf(req).id, req.params.itemId),
      );
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/items/bulk',
    {
      config: member,
      schema: {
        summary: 'Publish or take down many items',
        description:
          'Each item is decided on its own, in the order that you send. When the plan is full, the ' +
          'rest is refused with plan_limit. payments_off: it ships, and nobody can pay online at the moment. ' +
          'Offer to publish it for the booth alone, with ships=false in PATCH /items/{itemId}. removed: we have ' +
          'taken it down, so show its "removal", or that of removedItemId when it is there.',
        tags,
        body: z.strictObject({
          sellerId,
          itemIds: z.array(idSchema).min(1).max(businessConfig.inventory.bulkItems),
          visibility,
        }),
        response: {
          200: z.object({
            done: z.array(idSchema),
            refused: z.array(
              z.object({
                itemId: idSchema,
                reason: z.enum([
                  'not_found',
                  'not_available',
                  'removed',
                  'not_identified',
                  'payments_off',
                  'photo_required',
                  'payouts_required',
                  'plan_limit',
                  'catalog_conflict',
                ]),
                removedItemId: idSchema
                  .optional()
                  .describe(
                    'Only with removed: another item of this seller with the same certificate, which we have ' +
                      'taken down',
                  ),
              }),
            ),
          }),
          404: errorBodySchema,
        },
      },
    },
    async (req) => {
      const { itemIds } = req.body;
      const author = {
        sellerId: membershipOf(req, req.body.sellerId).sellerId,
        userId: accountOf(req).id,
      };
      return withTransaction(pool, (tx) =>
        setVisibility(tx, { jobs, payments }, author, [...new Set(itemIds)], req.body.visibility),
      );
    },
  );
};

/** Costs are between the owner and us, also when staff fill in a form (SELL-1, Q17). */
function refuseCostFromStaff(role: Membership['role'], costCents: number | null | undefined): void {
  if (role !== 'owner' && costCents !== undefined) {
    throw new HttpError(403, 'owner_only', 'Only the owner of the seller account can set the cost');
  }
}

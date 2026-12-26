import { createDatabase, withTransaction } from '@app/db';
import { DEAL_SIDES, SALE_STATES, VISIBILITIES } from '@app/domain';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf, membershipOf } from '../access.ts';
import type { ViewDependencies } from '../deal-views.ts';
import { errorBodySchema } from '../errors.ts';
import { centsSchema, publicSellerSchema } from '../fields.ts';
import { membershipForItem } from '../items.ts';
import { listSales, loadBoothSale, markSold, salesOf, undoSale, viewSales } from '../sales.ts';
import type { PhotoRouteOptions } from './photos.ts';

export const soldItemSchema = z.object({
  id: z.uuid(),
  title: z.string().nullable().describe('null = a slab that was sold before anyone named its card'),
});
export const saleShowSchema = z
  .object({ id: z.uuid(), name: z.string() })
  .nullable()
  .describe('null = not at a show');

const saleSchema = z
  .object({
    id: z.uuid(),
    you: z.enum(DEAL_SIDES).describe('Which side you are on'),
    item: soldItemSchema.extend({
      photo: z.string().nullable().describe('The front, small. The link works for an hour'),
    }),
    other: publicSellerSchema
      .nullable()
      .describe(
        'The other side. null = a buyer who paid at the table and whom the app does not know',
      ),
    priceCents: centsSchema.describe('All that the buyer paid, without tax'),
    currency: z.literal('USD'),
    soldAt: z.date(),
    show: saleShowSchema,
    offerId: z.uuid().nullable().describe('The accepted offer that it comes from'),
    canBeUndoneUntil: z.date().nullable().describe('null for the buyer'),
  })
  .meta({ id: 'Sale' });

const boothSaleSchema = saleSchema
  .extend({
    undoneAt: z
      .date()
      .nullable()
      .describe(
        'Not null when the same sale is sent again after it was taken back: it is not sold',
      ),
    heldFor: publicSellerSchema
      .nullable()
      .describe('Someone else had the item on hold, and the sale has ended that. Tell them'),
  })
  .meta({ id: 'BoothSale' });

const undoneSaleSchema = z
  .object({
    id: z.uuid(),
    undoneAt: z.date(),
    item: z
      .object({
        id: z.uuid(),
        visibility: z.enum(VISIBILITIES),
        saleState: z.enum(SALE_STATES),
        version: z.int(),
      })
      .describe('As it is now'),
    isPlanFull: z
      .boolean()
      .describe(
        'The item was published and is private now, because the plan has no place left for it. Always ' +
          'false when the sale was taken back before',
      ),
  })
  .meta({ id: 'UndoneSale' });

const tags = ['Sales'];
const member = { access: { who: 'seller_member', minLevel: 1 } } as const;

export const saleRoutes: FastifyPluginAsyncZod<PhotoRouteOptions> = async (
  app,
  { pool, storage, reportError },
) => {
  const db = createDatabase(pool);
  const viewsFor = (req: FastifyRequest): ViewDependencies => ({
    db,
    storage,
    onUnavailable: (error) => reportError(error, { requestId: req.id }),
  });

  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.post(
    '/items/:itemId/mark-sold',
    {
      config: member,
      schema: {
        summary: 'Mark an item as sold at the booth',
        description:
          'The buyer has paid at the table. Also for a private item, and for one that is on hold: the ' +
          'answer then says for whom it was. An app that was offline sends the time of the sale and its ' +
          'own id. The same id again changes nothing and answers 200, also after the sale was taken ' +
          'back. already_sold has the id of the other sale in its details.',
        tags,
        params: z.object({ itemId: z.uuid() }),
        body: z.strictObject({
          clientId: z.uuid().describe('A new one for each sale'),
          priceCents: centsSchema.describe('What was paid, which can be 0. Not the asking price'),
          showId: z
            .uuid()
            .nullable()
            .describe('A show at which the seller has a booth, also when it is over. null = none'),
          offerId: z
            .uuid()
            .optional()
            .describe('The accepted offer of the buyer. The only way to say who bought it'),
          soldAt: z.iso
            .datetime({ offset: true })
            .transform((time) => new Date(time))
            .optional()
            .describe('Leave it out for now. A time in the future counts as now'),
        }),
        response: {
          200: boothSaleSchema,
          201: boothSaleSchema,
          404: errorBodySchema,
          409: errorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const { itemId } = req.params;
      await membershipForItem(db, req, itemId);
      const { saleId, isNew } = await withTransaction(pool, (tx) =>
        markSold(tx, accountOf(req).id, itemId, req.body),
      );
      return reply.code(isNew ? 201 : 200).send(await loadBoothSale(viewsFor(req), saleId));
    },
  );

  app.post(
    '/sales/:saleId/undo',
    {
      config: member,
      schema: {
        summary: 'Take back a sale that was a mistake',
        description:
          'The item is available again. To correct a price, take the sale back and send a new one. ' +
          'Sending this again changes nothing.',
        tags,
        params: z.object({ saleId: z.uuid() }),
        response: { 200: undoneSaleSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    (req) => withTransaction(pool, (tx) => undoSale(tx, accountOf(req), req.params.saleId)),
  );

  app.get(
    '/sales',
    {
      config: { access: { who: 'account', minLevel: 1 } },
      schema: {
        summary: 'List sales or purchases',
        description:
          'Newest first. Sales that were taken back are missing. For the next page, send "next" as "after".',
        tags,
        querystring: z
          .strictObject({
            as: z.enum(DEAL_SIDES).describe('buyer: what you bought. seller: what was sold'),
            sellerId: z
              .uuid()
              .optional()
              .describe('Only as seller. Required for someone who belongs to several sellers'),
            showId: z.uuid().optional(),
            after: z.string().max(100).optional(),
            limit: z.coerce.number().int().min(1).max(100).default(30),
          })
          .refine((query) => query.as === 'seller' || query.sellerId === undefined, {
            path: ['sellerId'],
          }),
        response: {
          200: z.object({ sales: z.array(saleSchema), next: z.string().nullable() }),
          404: errorBodySchema,
        },
      },
    },
    async (req) => {
      const { as, sellerId, showId, ...page } = req.query;
      const side =
        as === 'buyer'
          ? { buyerId: accountOf(req).id }
          : { sellerId: membershipOf(req, sellerId).sellerId };
      const { rows, next } = await listSales(db, salesOf(side, showId), page);
      return { sales: await viewSales(viewsFor(req), as, rows), next };
    },
  );
};

import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import { DEAL_SIDES } from '@app/domain';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf, membershipOf } from '../access.ts';
import type { ViewDependencies } from '../deal-views.ts';
import { errorBodySchema } from '../errors.ts';
import { disputeSchema } from '../disputes.ts';
import { centsSchema, idSchema, publicSellerSchema } from '../fields.ts';
import { membershipForItem } from '../items.ts';
import { cutSchema, LINK_TIME } from '../photo-links.ts';
import { readTimeZone } from '../pnl.ts';
import { loadSaleDetails, saleDetailSchema } from '../sale-details.ts';
import {
  cancelSale,
  listSales,
  isTurnOf,
  loadBoothSale,
  markSold,
  readyToPay,
  salesOf,
  viewSales,
} from '../sales.ts';
import { loadSoldLately } from '../sold-lately.ts';
import type { MoneyRouteOptions } from './money-options.ts';

export const soldItemSchema = z.object({
  id: idSchema,
  title: z.string().nullable().describe('null = a slab that was sold before anyone named its card'),
});
export const saleShowSchema = z
  .object({ id: idSchema, name: z.string() })
  .nullable()
  .describe('null = not at a show');

/** The same fields as in the page of one sale, so that an app needs one way to show both. */
export const saleSchema = saleDetailSchema
  .pick({
    id: true,
    you: true,
    other: true,
    channel: true,
    state: true,
    paymentState: true,
    dueAt: true,
    endedBecause: true,
    priceCents: true,
    currency: true,
    shippingPaidBy: true,
    shippingCents: true,
    chargedCents: true,
    fees: true,
    soldBy: true,
    offerId: true,
  })
  .extend({
    isYourTurn: z
      .boolean()
      .describe(
        'Nothing goes on before you have done something: send the card, answer a dispute, look at a card that ' +
          'came back, or as the buyer send it back. GET /deals counts them as waitingSales',
      ),
    dispute: disputeSchema
      .pick({ id: true, reason: true, status: true })
      .nullable()
      .describe('The rest is on the page of the sale'),
    item: soldItemSchema.extend({
      photo: z.string().nullable().describe(`The front, small. ${LINK_TIME}`),
      photoCut: cutSchema,
    }),
    soldAt: z.date().describe('Online: when it was paid'),
    show: saleShowSchema,
  })
  .meta({ id: 'Sale' });

const boothSaleSchema = saleSchema
  .extend({
    heldFor: publicSellerSchema
      .extend({ threadId: idSchema.nullable().describe('The conversation with them') })
      .nullable()
      .describe(
        'Someone else had the item on hold or had paid for it online, and the sale has ended that. Tell them',
      ),
  })
  .meta({ id: 'BoothSale' });

const { givenUpLimit, givenUpDays } = businessConfig.bids;
const tags = ['Sales'];
const member = { access: { who: 'seller_member', minLevel: 1 } } as const;
/** Without a level: whoever is in a deal can follow and end it, also after a new email address (D29). */
const account = { access: { who: 'account' } } as const;
const saleParams = z.object({ saleId: idSchema });
const refusals = { 404: errorBodySchema, 409: errorBodySchema };

export const saleRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async (
  app,
  { pool, storage, jobs, payments, reportError },
) => {
  const db = createDatabase(pool);
  const viewsFor = (req: FastifyRequest): ViewDependencies => ({
    db,
    storage,
    onUnavailable: (error) => reportError(error, { requestId: req.id }),
  });

  app.post(
    '/items/:itemId/mark-sold',
    {
      config: member,
      schema: {
        summary: 'Mark an item as sold at the booth',
        description:
          'The buyer has paid at the booth. Also for a private item, and for one that is on hold: the ' +
          'answer then says for whom it was. An app that was offline sends the time of the sale and its ' +
          'own id. The same id again changes nothing and answers 200. A booth sale is final, so ask the ' +
          'person before you send it. A 409 is one of already_sold (its details have the id of the other ' +
          'sale), sold_online (someone has paid for it in the app: ask the person whether this is the right ' +
          'item, and then send it again with cancelsOnlineSale), no_such_offer (send it again without the offer) ' +
          'and no_such_show (send it again without the show).',
        tags,
        params: z.object({ itemId: idSchema }),
        body: z.strictObject({
          clientId: idSchema.describe('A new one for each sale'),
          priceCents: centsSchema.describe('What was paid, which can be 0. Not the asking price'),
          showId: idSchema
            .nullable()
            .describe('Where it was sold, also when that show is over. null = not at a show'),
          offerId: idSchema
            .optional()
            .describe(
              'The accepted offer of the buyer. The only way to say who bought it. An online one only when this ' +
                'sale ends it: the buyer pays at the booth after all',
            ),
          soldAt: z.iso
            .datetime({ offset: true })
            .transform((time) => new Date(time))
            .optional()
            .describe('Leave it out for now. A time in the future counts as now'),
          cancelsOnlineSale: z
            .boolean()
            .default(false)
            .describe(
              'Whoever has paid for it online gets everything back. Only after sold_online',
            ),
        }),
        response: { 200: boothSaleSchema, 201: boothSaleSchema, ...refusals },
      },
    },
    async (req, reply) => {
      const { itemId } = req.params;
      const { role } = await membershipForItem(db, req, itemId);
      const { saleId, isNew } = await withTransaction(pool, (tx) =>
        markSold(tx, jobs, accountOf(req).id, itemId, req.body),
      );
      return reply.code(isNew ? 201 : 200).send(await loadBoothSale(viewsFor(req), role, saleId));
    },
  );

  app.post(
    '/sales/:saleId/pay',
    {
      config: { ...account, limit: 'payments' },
      schema: {
        summary: 'Pay for a purchase whose payment has failed',
        description:
          'Only for the buyer. It asks the payment provider how the payment stands. When paymentState is failed, ' +
          'the app gives the secret to the payment provider, where the buyer takes another card or answers their ' +
          'bank. Then call this again: it says whether that has worked. It is one payment, so nobody can pay ' +
          'twice. While clientSecret is null there is nothing to do: wait while it is processing. Never store or ' +
          'log the secret. A 409 is sale_over (it was cancelled or the time was up, and nothing is charged or all ' +
          'of it goes back) or payments_off (they can only cancel it, or wait).',
        tags,
        params: saleParams,
        response: {
          200: z.object({ sale: saleDetailSchema, clientSecret: z.string().nullable() }),
          ...refusals,
        },
      },
    },
    async (req) => {
      const { saleId } = req.params;
      const person = accountOf(req);
      const deps = { pool, jobs, payments, reportError };
      const { clientSecret } = await readyToPay(deps, db, person, saleId);
      return { sale: await loadSaleDetails(viewsFor(req), person, saleId), clientSecret };
    },
  );

  app.post(
    '/sales/:saleId/cancel',
    {
      config: account,
      schema: {
        summary: 'Cancel an online sale or purchase',
        description:
          'The buyer can until it is paid, and the seller until the card is sent. The buyer gets everything back. ' +
          'What was paid already comes back to the seller as a private item. Sending it again changes nothing. ' +
          'A sale from a bid (its offer has a bidId) counts when the seller cancels it: after ' +
          `${givenUpLimit} of them within ${givenUpDays} days they cannot accept bids until the older ones ` +
          `are ${givenUpDays} days old, so say this first. One whose payment has failed does not count, and ` +
          'ends by itself at dueAt when the buyer does not pay. ' +
          'A 409 is too_late (it is paid and you are the buyer, or it is sent) or sale_over (something else has ' +
          'ended it before): load it again.',
        tags,
        params: saleParams,
        response: { 200: saleDetailSchema, ...refusals },
      },
    },
    async (req) => {
      const { saleId } = req.params;
      await withTransaction(pool, (tx) => cancelSale(tx, jobs, accountOf(req), saleId));
      return loadSaleDetails(viewsFor(req), accountOf(req), saleId);
    },
  );

  app.get(
    '/sales',
    {
      config: account,
      schema: {
        summary: 'List sales or purchases',
        description:
          'Newest first. What was bought online is in here from the moment when it is paid, also when the money ' +
          'went back later. Before that it is in GET /deals. For the next page, send "next" as "after".',
        tags,
        querystring: z
          .strictObject({
            as: z.enum(DEAL_SIDES).describe('buyer: what you bought. seller: what was sold'),
            sellerId: idSchema
              .optional()
              .describe('Only as seller. Required for someone who belongs to several sellers'),
            showId: idSchema.optional(),
            open: z
              .literal('true')
              .optional()
              .describe('Only what is not over: to send, on its way, being looked at, or disputed'),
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
      const { as, sellerId, showId, open, ...page } = req.query;
      const seller = as === 'seller' ? membershipOf(req, sellerId) : undefined;
      const side = seller ?? { buyerId: accountOf(req).id };
      const where = salesOf(side, { showId, isOpen: open === 'true' });
      const isYourTurn = isTurnOf(accountOf(req).id, as);
      const { rows, next } = await listSales(db, where, page, isYourTurn);
      return { sales: await viewSales(viewsFor(req), seller?.role ?? 'buyer', rows), next };
    },
  );
  app.get(
    '/seller/sold-lately',
    {
      config: member,
      schema: {
        summary: 'Show what was sold today and in the last days',
        description:
          'Seven days, today last, also those on which nothing was sold. Sales at the booth and online, each on the day ' +
          'when it was paid, without those that were refunded: the same numbers as in GET /seller/pnl, for everybody ' +
          'who works for the seller and in every plan. It never says what a card cost or what was kept of a sale.',
        tags,
        querystring: z.strictObject({
          sellerId: idSchema
            .optional()
            .describe('Required for someone who belongs to several sellers'),
          timeZone: z
            .string()
            .max(60)
            .describe('Whose days these are, from the phone: America/Chicago'),
        }),
        response: {
          200: z.object({
            currency: z.literal('USD'),
            timeZone: z.string().describe('The one of the request, as it is spelled'),
            days: z.array(
              z.object({
                date: z.iso.date().describe('2026-03-07, on the clock of the seller'),
                count: z.int().min(0),
                revenueCents: z.int().min(0).describe('All that the buyers paid, with shipping'),
              }),
            ),
          }),
          404: errorBodySchema,
        },
      },
    },
    async (req) => {
      const { sellerId } = membershipOf(req, req.query.sellerId);
      const timeZone = readTimeZone(req.query.timeZone);
      return { currency: 'USD' as const, ...(await loadSoldLately(db, sellerId, timeZone)) };
    },
  );
};

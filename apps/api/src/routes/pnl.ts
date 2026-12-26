import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import { OFFER_CHANNELS } from '@app/domain';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf, membershipOf, ownSellerIdOf } from '../access.ts';
import { errorBodySchema, HttpError } from '../errors.ts';
import { centsSchema, lineSchema } from '../fields.ts';
import {
  addExpense,
  deleteExpense,
  listExpenses,
  listSaleReports,
  listShowReports,
  loadExpense,
  loadReport,
} from '../pnl.ts';
import { saleShowSchema, soldItemSchema } from './sales.ts';

const count = z.int().min(0);
/** Of many items together, so without the limit for one price. */
const sum = z.int().min(0);
const profit = z.int().describe('Below 0 for a loss');
const currency = z.literal('USD');

const revenue = sum.describe('All that the buyers paid, with shipping');
const fees = sum.describe('What was kept of it for card processing and for the app');

const reportSchema = z.object({
  sales: z.object({ count, revenueCents: revenue, feesCents: fees }),
  ofKnownCost: z.object({ count, revenueCents: sum, feesCents: sum, costCents: sum }),
  withoutCost: z
    .object({ count, revenueCents: sum, feesCents: sum })
    .describe('Sales of items whose cost is not filled in. They are not in the profit'),
  refunded: z
    .object({ count, revenueCents: sum })
    .describe('The money went back to the buyer. They are in no other number'),
  expensesCents: sum,
  profitCents: profit.describe(
    'ofKnownCost.revenueCents - ofKnownCost.feesCents - ofKnownCost.costCents - expensesCents',
  ),
});

const expenseSchema = z
  .object({
    id: z.uuid(),
    show: saleShowSchema,
    spentOn: z.iso.date(),
    amountCents: centsSchema,
    currency,
    note: z.string(),
  })
  .meta({ id: 'Expense' });

/** Postgres knows fewer years than JavaScript, and nobody needs another century. */
const day = z.iso.date().regex(/^20/);
const showId = z.uuid().optional();
const period = {
  from: day.optional().describe('The first day: 2026-03-07'),
  to: day.optional().describe('The last day, included'),
  timeZone: z
    .string()
    .max(60)
    .optional()
    .describe('Whose days these are: America/Chicago. Required with from or to'),
};
const page = {
  after: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
};
const next = z.string().nullable();

const tags = ['Profit'];
const owner = { access: { who: 'seller_owner', minLevel: 1 } } as const;

/** The seller of the caller, when their plan has this report. What they typed in is open in every plan (Q39). */
function sellerWith(req: FastifyRequest, report: 'profitReport' | 'profitByShow'): string {
  const { sellerId, plan } = membershipOf(req, ownSellerIdOf(req));
  if (!businessConfig.plans[plan][report]) {
    throw new HttpError(403, 'plan_required', 'Your plan does not include this report');
  }
  return sellerId;
}
/** One show is as much as the list of all shows. */
const reportOn = (id: string | undefined) => (id === undefined ? 'profitReport' : 'profitByShow');
const PLAN_REQUIRED =
  'A 403 with plan_required means that a larger plan has it: show the plans. Nothing is lost until then.';

/** What a seller paid and earned. Only the owner may know it, and not the staff (Q17). */
export const pnlRoutes: FastifyPluginAsyncZod<{ pool: Pool }> = async (app, { pool }) => {
  const db = createDatabase(pool);

  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.get(
    '/seller/pnl',
    {
      config: owner,
      schema: {
        summary: 'Show profit and loss',
        description:
          'Of all time, or of some days or one show. A sale belongs to the day when it happened, an online one ' +
          'to the day when it was paid, and an expense to the day that was typed in. The app does not know ' +
          `what a stamp cost: add it as an expense. One show needs a larger plan than the rest. ${PLAN_REQUIRED}`,
        tags,
        querystring: z.strictObject({ ...period, showId }),
        response: {
          200: reportSchema.extend({
            currency,
            onHand: z
              .object({
                count,
                costCents: sum,
                withoutCostCount: count.describe('How many of them have no cost'),
              })
              .describe('Everything that is not sold now, whatever the days and the show'),
          }),
        },
      },
    },
    async (req) => ({
      currency: 'USD' as const,
      ...(await loadReport(db, sellerWith(req, reportOn(req.query.showId)), req.query)),
    }),
  );

  app.get(
    '/seller/pnl/shows',
    {
      config: owner,
      schema: {
        summary: 'Show profit and loss for each show',
        description:
          'The shows with a sale or an expense, the newest first. withoutShow has all the rest, and is the ' +
          `same on each page, with all online sales. For the next page, send "next" as "after". ${PLAN_REQUIRED}`,
        tags,
        querystring: z.strictObject(page),
        response: {
          200: z.object({
            currency,
            shows: z.array(
              reportSchema.extend({
                show: z.object({
                  id: z.uuid(),
                  name: z.string(),
                  startsAt: z.date(),
                  endsAt: z.date(),
                  timeZone: z.string().describe('America/Chicago'),
                }),
              }),
            ),
            withoutShow: reportSchema,
            next,
          }),
        },
      },
    },
    async (req) => ({
      currency: 'USD' as const,
      ...(await listShowReports(db, sellerWith(req, 'profitByShow'), req.query)),
    }),
  );

  app.get(
    '/seller/pnl/items',
    {
      config: owner,
      schema: {
        summary: 'Show profit and loss for each sale',
        description:
          'Newest first, without the expenses and without sales that were refunded. For the next page, send ' +
          `"next" as "after". One show needs a larger plan than the rest. ${PLAN_REQUIRED}`,
        tags,
        querystring: z.strictObject({ ...period, showId, ...page }),
        response: {
          200: z.object({
            sales: z.array(
              z.object({
                id: z.uuid(),
                item: soldItemSchema,
                channel: z.enum(OFFER_CHANNELS),
                priceCents: centsSchema,
                revenueCents: revenue,
                feesCents: fees,
                costCents: centsSchema
                  .nullable()
                  .describe('null = not known. Fill it in on the item, also now that it is sold'),
                profitCents: profit.nullable().describe('null when the cost is not known'),
                currency,
                show: saleShowSchema,
                soldAt: z.date(),
              }),
            ),
            next,
          }),
        },
      },
    },
    (req) => listSaleReports(db, sellerWith(req, reportOn(req.query.showId)), req.query),
  );

  app.get(
    '/seller/expenses',
    {
      config: owner,
      schema: {
        summary: 'List the expenses',
        description: 'The newest day first. For the next page, send "next" as "after".',
        tags,
        querystring: z.strictObject({ showId, ...page }),
        response: { 200: z.object({ expenses: z.array(expenseSchema), next }) },
      },
    },
    (req) => listExpenses(db, ownSellerIdOf(req), req.query),
  );

  app.post(
    '/seller/expenses',
    {
      config: owner,
      schema: {
        summary: 'Add an expense',
        description:
          'A table, gas and the like. An app that was offline can send a clientId of its own: the same ' +
          'one again adds nothing and answers 200, unless the expense was deleted since. A 409 is no_such_show.',
        tags,
        body: z.strictObject({
          clientId: z.uuid().optional(),
          showId: z
            .uuid()
            .nullable()
            .describe('What it was for, also when that show is over or cancelled. null = no show'),
          spentOn: day.describe('2026-03-07'),
          amountCents: centsSchema.min(1),
          note: lineSchema(200).describe('Table at the show'),
        }),
        response: { 200: expenseSchema, 201: expenseSchema, 409: errorBodySchema },
      },
    },
    async (req, reply) => {
      const author = { sellerId: ownSellerIdOf(req), userId: accountOf(req).id };
      const { expense, isNew } = await withTransaction(pool, async (tx) => {
        const added = await addExpense(tx, author, req.body);
        return { expense: await loadExpense(tx, added.expenseId), isNew: added.isNew };
      });
      return reply.code(isNew ? 201 : 200).send(expense);
    },
  );

  app.delete(
    '/seller/expenses/:expenseId',
    {
      config: owner,
      schema: {
        summary: 'Delete an expense',
        tags,
        params: z.object({ expenseId: z.uuid() }),
        response: { 204: z.null(), 404: errorBodySchema },
      },
    },
    async (req, reply) => {
      const author = { sellerId: ownSellerIdOf(req), userId: accountOf(req).id };
      await withTransaction(pool, (tx) => deleteExpense(tx, author, req.params.expenseId));
      return reply.code(204).send(null);
    },
  );
};

import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import {
  CARRIERS,
  DEAL_STATES,
  DISPUTE_ANSWERS,
  DISPUTE_REASONS,
  PAYMENT_STATES,
} from '@app/domain';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { findForeignDispute, listWaiting, loadCase, writeDown } from '../admin-disputes.ts';
import { lockDeal } from '../aftercare.ts';
import { ADMIN_DECISIONS, decideDispute, disputeSchema } from '../disputes.ts';
import { errorBodySchema } from '../errors.ts';
import { evidenceSchema } from '../evidence.ts';
import { centsSchema, publicSellerSchema, textSchema } from '../fields.ts';
import type { MoneyRouteOptions } from './money-options.ts';

const personSchema = publicSellerSchema
  .extend({
    status: z
      .enum(['active', 'suspended'])
      .describe('A check is also opened when one of the two is suspended'),
  })
  .meta({ id: 'DisputePerson' });

const waitingSchema = z
  .object({
    id: z.uuid(),
    saleId: z.uuid(),
    title: z.string().nullable(),
    priceCents: centsSchema,
    reason: z.enum(DISPUTE_REASONS),
    answer: z.enum(DISPUTE_ANSWERS).nullable().describe('none: the seller did not answer in time'),
    openedAt: z.date(),
    buyer: personSchema,
    seller: personSchema,
  })
  .meta({ id: 'WaitingDispute' });

const caseSchema = disputeSchema
  .extend({
    sale: z.object({
      id: z.uuid(),
      title: z.string().nullable(),
      state: z.enum(DEAL_STATES),
      paymentState: z.enum(PAYMENT_STATES),
      dueAt: z.date().nullable(),
      priceCents: centsSchema,
      chargedCents: centsSchema,
      soldAt: z.date().nullable(),
      itemId: z.uuid().describe('Its page is GET /admin/items/{itemId}'),
      itemRemovedAt: z
        .date()
        .nullable()
        .describe(
          'When we took the item down. The seller is then not paid before an admin has decided, and the buyer ' +
            'cannot take a dispute back. When the buyer reports nothing, a check is opened ' +
            `${businessConfig.windows.inspectionMinutes / 60} hours after the delivery. null = we have not`,
        ),
    }),
    buyer: personSchema,
    seller: personSchema,
    sentTo: z
      .object({ city: z.string(), region: z.string(), postalCode: z.string() })
      .describe('Compare it with the page of the carrier'),
    canReturn: z.boolean().describe('false: the only decisions are refund and complete'),
    shipments: z.array(
      z.object({
        direction: z.enum(['to_buyer', 'to_seller']),
        carrier: z.enum(CARRIERS),
        trackingNumber: z.string(),
        trackingUrl: z.string(),
        shippedAt: z.date(),
        deliveredAt: z.date().nullable(),
        deliveredBy: z.enum(['receiver', 'deadline']).nullable(),
        signatureRequired: z.boolean(),
        replacedAt: z
          .date()
          .nullable()
          .describe('When the sender corrected this number. null: it is the present one'),
      }),
    ),
    photos: z.array(evidenceSchema),
    bankCases: z
      .array(
        z.object({
          status: z.enum(['open', 'won', 'lost']),
          reason: z.string().describe('The word of the payment provider'),
          amountCents: z.int(),
          respondBy: z.date().nullable(),
        }),
      )
      .describe('Answer an open one in the Stripe Dashboard before respondBy'),
  })
  .meta({ id: 'DisputeCase' });

const tags = ['Admin'];
const admin = { access: { who: 'admin' } } as const;
const params = z.object({ disputeId: z.uuid().toLowerCase() });

export const adminDisputeRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async (
  app,
  { pool, storage, jobs, reportError },
) => {
  const db = createDatabase(pool);
  const show = (req: FastifyRequest, saleId: string) =>
    loadCase(
      { db, storage, onUnavailable: (error) => reportError(error, { requestId: req.id }) },
      saleId,
    );

  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.get(
    '/admin/disputes',
    {
      config: admin,
      schema: {
        summary: 'List the disputes that wait for an admin',
        description: 'The oldest first. For the next page, send "next" as "after".',
        tags,
        querystring: z.strictObject({
          after: z.uuid().optional(),
          limit: z.coerce.number().int().min(1).max(100).default(30),
        }),
        response: {
          200: z.object({ disputes: z.array(waitingSchema), next: z.string().nullable() }),
        },
      },
    },
    (req) => listWaiting(db, req.query),
  );

  app.get(
    '/admin/disputes/:disputeId',
    {
      config: admin,
      schema: {
        summary: 'Look at a dispute',
        description:
          'With the notes and photos of both sides and the tracking numbers. It is written down who ' +
          'looked. A 409 is own_deal: you bought or sold this card, or work for the seller, so another ' +
          'admin has to look at it.',
        tags,
        params,
        response: { 200: caseSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { disputeId } = req.params;
      const { id: adminId } = accountOf(req);
      const saleId = await findForeignDispute(db, adminId, disputeId);
      await withTransaction(pool, (tx) => writeDown(tx, adminId, disputeId));
      return show(req, saleId);
    },
  );

  app.post(
    '/admin/disputes/:disputeId/decision',
    {
      config: admin,
      schema: {
        summary: 'Decide a dispute',
        description:
          'refund: the buyer gets everything back. return: the same, after the card has come back. ' +
          'complete: the seller gets the money. Refund and complete are final. The same decision again of ' +
          'the same admin changes nothing. A 409 is one of already_decided (its details have the ' +
          'decision), not_your_turn (it waits for one of the two sides), own_deal, not_returnable (it ' +
          'never came, or it was asked for once already) and address_required (the seller has no address ' +
          'for a return: choose another decision, or ask them to add one).',
        tags,
        params,
        body: z.strictObject({
          decision: z.enum(ADMIN_DECISIONS),
          note: textSchema(businessConfig.disputes.noteLength).describe('Both sides read it'),
        }),
        response: { 200: caseSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { id: adminId } = accountOf(req);
      const saleId = await findForeignDispute(db, adminId, req.params.disputeId);
      await withTransaction(pool, async (tx) => {
        const { dispute, ...deal } = await lockDeal(tx, saleId);
        if (dispute === undefined) throw new Error('The dispute is gone');
        await decideDispute(tx, jobs, { ...deal, dispute }, adminId, req.body);
        await writeDown(tx, adminId, req.params.disputeId); // the answer shows the whole case
      });
      return show(req, saleId);
    },
  );
};

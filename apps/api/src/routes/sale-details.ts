import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import { CARRIERS } from '@app/domain';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { lockDeal } from '../aftercare.ts';
import { errorBodySchema } from '../errors.ts';
import { idSchema } from '../fields.ts';
import { findSide, loadSaleDetails, saleDetailSchema, setAnonymous } from '../sale-details.ts';
import { addShipment, confirmReceipt } from '../shipments.ts';
import type { MoneyRouteOptions } from './money-options.ts';

const tags = ['Sales'];
const INSPECTION_HOURS = businessConfig.windows.inspectionMinutes / 60;
// Without a level: whoever is in a deal must be able to follow it, also after a new email address.
const party = { access: { who: 'account' } } as const;
const params = z.object({ saleId: idSchema });

export const saleDetailRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async (
  app,
  { pool, storage, jobs, reportError },
) => {
  const db = createDatabase(pool);
  const show = (req: FastifyRequest, saleId: string) =>
    loadSaleDetails(
      { db, storage, onUnavailable: (error) => reportError(error, { requestId: req.id }) },
      accountOf(req),
      saleId,
    );

  app.get(
    '/sales/:saleId',
    {
      config: party,
      schema: {
        summary: 'Show a sale or purchase',
        tags,
        params,
        response: { 200: saleDetailSchema, 404: errorBodySchema },
      },
    },
    (req) => show(req, req.params.saleId),
  );

  app.patch(
    '/sales/:saleId',
    {
      config: party,
      schema: {
        summary: 'Show or hide your name on a purchase',
        description:
          'Only the buyer, before and after the sale is completed, as often as they want. Everyone else gets ' +
          '404, the seller too. A 409 is not_online: a sale at a booth is never public, so show no switch ' +
          'for it. Next to the switch: "Everyone will see that you bought this card and what you paid. ' +
          'People may also recognise your rating and other bids of yours." When someone hides their name ' +
          'again: "Someone may have seen it before." When someone buys without a name: "If you sell the ' +
          'same slab here later, people can see that it was you."',
        tags,
        params,
        body: z.strictObject({ isAnonymous: z.boolean() }),
        response: { 200: saleDetailSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { saleId } = req.params;
      await withTransaction(pool, (tx) =>
        setAnonymous(tx, accountOf(req), saleId, req.body.isAnonymous),
      );
      return show(req, saleId);
    },
  );

  app.post(
    '/sales/:saleId/shipment',
    {
      config: party,
      schema: {
        summary: 'Say that a card is on its way',
        description:
          'The seller sends what was paid, and the buyer sends a card back that has to go back. Another ' +
          'number corrects the first one, until the receiver has said that the parcel is there. That is ' +
          'also possible in a dispute, and an admin sees both numbers. The same number again changes ' +
          'nothing and answers 200. A 409 is one of signature_required (ask the person to order a ' +
          'signature, and send it again with signatureOrdered), payment_disputed (the bank of the buyer ' +
          'wants the money back: tell the seller not to send the card), not_your_turn (load the sale ' +
          'again) and sale_over (nothing has to be sent any more).',
        tags,
        params,
        body: z.strictObject({
          carrier: z.enum(CARRIERS),
          trackingNumber: z
            .string()
            .max(100)
            .describe('As typed or scanned. We take out spaces and the ZIP code of the receiver'),
          signatureOrdered: z
            .boolean()
            .optional()
            .describe('The person has ordered a signature from the carrier'),
        }),
        response: {
          200: saleDetailSchema,
          201: saleDetailSchema,
          404: errorBodySchema,
          409: errorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const { saleId } = req.params;
      const { id } = accountOf(req);
      const { you } = await findSide(db, accountOf(req), saleId);
      const isNew = await withTransaction(pool, async (tx) =>
        addShipment(tx, jobs, await lockDeal(tx, saleId), { id, you }, req.body),
      );
      return reply.code(isNew ? 201 : 200).send(await show(req, saleId));
    },
  );

  app.post(
    '/sales/:saleId/received',
    {
      config: party,
      schema: {
        summary: 'Say that the card is there',
        description:
          `The buyer has the card: their ${INSPECTION_HOURS} hours to report a problem begin. When we had assumed it before, ` +
          'they go on, and not_received is not possible any more. Or the seller has the card back: the ' +
          'buyer gets all their money. Ask the person before you send it. A 409 is one of ' +
          'not_shipped (nothing is on its way), dispute_open (most often the buyer has said that it never ' +
          'came: load the sale, and offer to report another problem or to withdraw that, each only while ' +
          'report_problem or withdraw is in "actions") and sale_over (load the sale again).',
        tags,
        params,
        response: { 200: saleDetailSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { saleId } = req.params;
      const { id } = accountOf(req);
      const { you } = await findSide(db, accountOf(req), saleId);
      await withTransaction(pool, async (tx) =>
        confirmReceipt(tx, jobs, await lockDeal(tx, saleId), { id, you }),
      );
      return show(req, saleId);
    },
  );
};

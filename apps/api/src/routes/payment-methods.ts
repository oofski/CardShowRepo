import { createDatabase, withTransaction } from '@app/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { findAddress, saveAddress } from '../addresses.ts';
import { errorBodySchema, HttpError } from '../errors.ts';
import { addressSchema, paymentMethodIdSchema } from '../fields.ts';
import { findCustomer, listCards, removeCard } from '../payment-methods.ts';
import type { MoneyRouteOptions } from './money-options.ts';

const paymentMethodSchema = z
  .object({
    id: z.string(),
    brand: z.string().describe('visa'),
    last4: z.string(),
    expMonth: z.int(),
    expYear: z.int(),
  })
  .meta({ id: 'PaymentMethod' });
const savedAddressSchema = z
  .object({ ...addressSchema.shape, line2: z.string().nullable() })
  .meta({ id: 'Address' });

const tags = ['Account'];
const account = { access: { who: 'account' } } as const;

export const paymentMethodRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async (
  app,
  { pool, payments },
) => {
  const db = createDatabase(pool);

  app.post(
    '/me/payment-methods',
    {
      config: {
        access: { who: 'account', minLevel: 1 },
        limit: 'newCards',
        needsPayments: true,
      },
      schema: {
        summary: 'Begin to save a card',
        description:
          'The app sends the card to the payment provider itself, with this secret, and we never see it. ' +
          'Never store or log the secret. After that the card is in the list.',
        tags,
        response: { 201: z.object({ clientSecret: z.string() }) },
      },
    },
    async (req, reply) => {
      const customerRef = await findCustomer(pool, payments, accountOf(req));
      return reply.code(201).send(await payments.startSavingCard(customerRef));
    },
  );

  app.get(
    '/me/payment-methods',
    {
      config: { ...account, limit: 'savedCards' },
      schema: {
        summary: 'List your saved cards',
        description:
          'A 409 is payments_off: there are some, and nobody can look at them at the moment.',
        tags,
        response: {
          200: z.object({ paymentMethods: z.array(paymentMethodSchema) }),
          409: errorBodySchema,
        },
      },
    },
    async (req) => ({ paymentMethods: await listCards(payments, accountOf(req)) }),
  );

  app.delete(
    '/me/payment-methods/:paymentMethodId',
    {
      config: { ...account, limit: 'savedCards' },
      schema: {
        summary: 'Remove a saved card',
        description:
          'A 409 is in_use (an open offer, an open bid or an unpaid purchase would be charged to it: ' +
          'withdraw the offer or the bid, or cancel or pay the purchase first) or payments_off.',
        tags,
        params: z.object({ paymentMethodId: paymentMethodIdSchema }),
        response: { 204: z.null(), 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req, reply) => {
      await removeCard(db, payments, accountOf(req), req.params.paymentMethodId);
      return reply.code(204).send(null);
    },
  );

  app.get(
    '/me/address',
    {
      config: account,
      schema: {
        summary: 'Show where your cards are sent',
        tags,
        response: { 200: savedAddressSchema, 404: errorBodySchema },
      },
    },
    async (req) => {
      const address = await findAddress(db, accountOf(req).id);
      if (address === undefined) throw new HttpError(404, 'not_found', 'There is no address yet');
      return address;
    },
  );

  app.put(
    '/me/address',
    {
      config: account,
      schema: {
        summary: 'Say where your cards are sent',
        description:
          'Also where a seller gets back a card. For what is accepted from now on: a purchase keeps the address ' +
          'that it was made with.',
        tags,
        body: addressSchema,
        response: { 200: savedAddressSchema },
      },
    },
    async (req) => {
      const address = { ...req.body, line2: req.body.line2 || null };
      await withTransaction(pool, (tx) => saveAddress(tx, accountOf(req).id, address));
      return address;
    },
  );
};

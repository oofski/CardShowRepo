import { businessConfig } from '@app/config';
import { PLANS } from '@app/domain';
import type { PaymentProvider } from '@app/providers';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

const settingsSchema = z
  .object({
    onlinePayments: z
      .boolean()
      .describe(
        'false: nobody can pay online at the moment, and whatever begins with it is refused with 409 payments_off. ' +
          'Hide saving a card, the address, bidding and accepting bids, online offers, "ships" of items and ' +
          'listings, the ID and payout check, and buying a plan. Sellers and buyers meet at the table: offers there, ' +
          'holds, sold cards, messages, want lists, search and photos work as always. What had begun before goes on, ' +
          'so still show purchases, online sales, online offers, bids, saved cards and a paid plan where there are any',
      ),
    minimumAge: z
      .int()
      .describe('Ask whether they are that old, and send it as confirmedAge in POST /me'),
    plans: z
      .array(
        z.object({
          plan: z.enum(PLANS),
          monthlyPriceCents: z.int().nullable().describe('null = agreed with each seller'),
          publishedItemLimit: z.int().nullable().describe('null = no limit'),
          appFeeBps: z.int().describe('Of the price of an item that is sold online. 400 = 4%'),
          staffLogins: z.boolean(),
          profitReport: z.boolean(),
          profitByShow: z.boolean(),
        }),
      )
      .describe('The smallest first. They count too while nobody can buy one: then we give them'),
  })
  .meta({ id: 'Settings' });

/** What the app has to know before it shows anything. The same for everyone. */
export const settingsRoutes: FastifyPluginAsyncZod<{
  payments: Pick<PaymentProvider, 'isOn'>;
}> = async (app, { payments }) => {
  const { minimumAge, plans } = businessConfig;

  app.get(
    '/settings',
    {
      config: { access: { who: 'anyone' } },
      schema: {
        summary: 'Show what is switched on, and the plans',
        description:
          'Load it at the start, and again after a 409 payments_off. Keep the last answer for when the phone is ' +
          'offline.',
        tags: ['Settings'],
        response: { 200: settingsSchema },
      },
    },
    async () => ({
      onlinePayments: payments.isOn,
      minimumAge,
      plans: PLANS.map((plan) => ({ plan, ...plans[plan] })),
    }),
  );
};

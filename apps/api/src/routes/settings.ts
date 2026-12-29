import { businessConfig } from '@app/config';
import { GRADERS, PLANS } from '@app/domain';
import type { GraderProvider, PaymentProvider } from '@app/providers';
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
    processing: z
      .object({
        rateBps: z.int().describe('Of the whole charge, with shipping. 290 = 2.9%'),
        fixedCents: z.int(),
      })
      .describe(
        'What taking a payment costs, and the seller pays. It is a part of the app fee where there is one, and when ' +
          'it is more than that fee, the seller pays only this',
      ),
    times: z
      .object({
        boothOfferMinutes: z.int().describe('An offer at the table'),
        boothHoldMinutes: z.int().describe('To buy at the table what was accepted'),
        onlineOfferMinutes: z.int(),
        bidMinutes: z.int(),
        collectionOfferMinutes: z
          .int()
          .describe('An offer for a card that is only shown in a collection'),
        collectionHoldMinutes: z
          .int()
          .describe('So long such a card is held once the two have agreed'),
        inspectionMinutes: z.int().describe('To report a problem, from the delivery'),
        notReceivedAfterMinutes: z
          .int()
          .describe('From when it was sent. Only then a buyer can say that it never came'),
        disputeAnswerMinutes: z.int().describe('For the seller to answer a problem'),
        ratingMinutes: z.int().describe('To rate the other side'),
      })
      .describe(
        'How long something lasts, for a sentence before there is one. What has begun has its own end',
      ),
    waitlistDays: z.int().describe('So long an email stays on the waitlist'),
    pushKey: z
      .string()
      .nullable()
      .describe(
        'applicationServerKey for PushManager.subscribe(), see POST /me/devices. null = do not offer news while ' +
          'the app is closed',
      ),
    graderChecks: z
      .array(z.enum(GRADERS))
      .describe(
        'The graders that can be asked about the number of a slab now: POST /items/{itemId}/cert-check. Offer it for ' +
          'no other one',
      ),
  })
  .meta({ id: 'Settings' });

/** What the app has to know before it shows anything. The same for everyone. */
export const settingsRoutes: FastifyPluginAsyncZod<{
  payments: Pick<PaymentProvider, 'isOn'>;
  graders: readonly Pick<GraderProvider, 'grader'>[];
  pushKey: string | undefined;
}> = async (app, { payments, graders, pushKey = null }) => {
  const { minimumAge, plans, processing, windows, waitlist } = businessConfig;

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
      processing,
      times: windows, // the answer has only what the schema names
      waitlistDays: waitlist.keepDays,
      pushKey,
      graderChecks: graders.map(({ grader }) => grader),
    }),
  );
};

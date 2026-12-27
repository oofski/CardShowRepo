import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import { BID_ENDED, BID_STATES, GRADERS, VISIBILITIES } from '@app/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { acceptBid } from '../accept-bid.ts';
import { accountOf, membershipOf } from '../access.ts';
import { BIDS_FROM_LEVEL, checkBidCard, placeBid, withdrawBid } from '../bids.ts';
import { loadOffers, offerSchema } from '../deal-views.ts';
import { errorBodySchema } from '../errors.ts';
import { centsSchema, idSchema, paymentMethodIdSchema, publicSellerSchema } from '../fields.ts';
import { noSuch } from '../offers.ts';
import { listBids, loadBid } from '../own-bids.ts';
import { ITEM_REFUSALS, listBidsForSeller } from '../seller-bids.ts';
import type { MoneyRouteOptions } from './money-options.ts';

const { givenUpLimit, givenUpDays, atTableLimit } = businessConfig.bids;
const { unpaidLimit, unpaidDays, shownEveryMinutes } = businessConfig.bids;
const BID_HOURS = businessConfig.windows.bidMinutes / 60;
/** Until then nobody hears that one is over. */
const BIDS_CHANGE = `the bids change for everyone every ${shownEveryMinutes} minutes, counted from midnight UTC`;
/** What the app does about it. */
const NOT_SOLD_ONLINE =
  'publish it as live, with shipping. When it is that already, the ID and payout check of the seller is ' +
  'missing: GET /seller/onboarding says what it needs, and only the owner can do it. When publishing it is ' +
  'refused with removed, we have taken down another item of this seller with the same certificate, and this ' +
  'one cannot be sold either: show what that answer says';
const REMOVED =
  'we have taken it down, and it cannot be sold: show its "removal", from GET /items/{id}';
const NO_PAGE =
  'Its page can be 404, when nobody shows a copy any more. Then show the title without a link';

const what = {
  id: idSchema,
  cardId: idSchema.nullable().describe(NO_PAGE),
  sealedProductId: idSchema.nullable().describe(`One of the two. ${NO_PAGE}`),
  slab: z
    .object({ grader: z.enum(GRADERS), grade: z.string() })
    .nullable()
    .describe('The exact grade. null = a sealed box'),
  title: z.string(),
  amountCents: centsSchema.describe('All that the bidder pays. The seller pays for shipping'),
  currency: z.literal('USD'),
};
const bidSchema = z
  .object({
    ...what,
    cardId: what.cardId.describe(`${NO_PAGE}. The bid can only be withdrawn`),
    sealedProductId: what.sealedProductId.describe(
      `One of the two. ${NO_PAGE}. The bid can only be withdrawn`,
    ),
    isAnonymous: z.boolean(),
    status: z.enum(BID_STATES),
    endedBecause: z
      .enum(BID_ENDED)
      .nullable()
      .describe(
        'replaced: a later bid of yours has taken its place. card_corrected: the card was written down ' +
          'wrongly and is another one, so look at it and bid again. suspended: your account was suspended',
      ),
    expiresAt: z.date(),
    shownFrom: z
      .date()
      .nullable()
      .describe('When others see it. null = they see it already, or it is over'),
    offerId: idSchema
      .nullable()
      .describe(
        'Only of an accepted one: the purchase is in GET /offers/{id}, also when it failed',
      ),
    createdAt: z.date(),
  })
  .meta({ id: 'Bid' });
const sellerBidSchema = z
  .object({
    ...what,
    bidder: publicSellerSchema
      .nullable()
      .describe('null = anonymous. You learn who it is when you accept the bid'),
    youGetCents: centsSchema
      .nullable()
      .describe('After all fees, before the postage. Only for the owner of the seller account'),
    items: z
      .array(
        z.object({
          id: idSchema,
          serial: z.string().nullable(),
          certNumber: z.string().nullable(),
          visibility: z.enum(VISIBILITIES),
          priceCents: centsSchema.nullable(),
          refusal: z
            .enum(ITEM_REFUSALS)
            .nullable()
            .describe(
              `Why this one cannot be sold to the bid now. removed: ${REMOVED}. on_hold: someone has it on hold. ` +
                `not_sold_online: ${NOT_SOLD_ONLINE}. above_price: it costs less than the bid, so raise its ` +
                'price first',
            ),
        }),
      )
      .describe('What you have of it, 10 at most, first those that you can sell now'),
  })
  .meta({ id: 'BidForSeller' });

const refusals = { 404: errorBodySchema, 409: errorBodySchema };
const tags = ['Bids'];
const params = z.object({ bidId: idSchema });
const page = {
  after: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
};
const next = z.string().nullable();

/** Public bids (DEAL-2, DEAL-5). */
export const bidRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async (
  app,
  { pool, storage, jobs, payments, reportError },
) => {
  const db = createDatabase(pool);

  app.post(
    '/bids',
    {
      config: {
        access: { who: 'account', minLevel: BIDS_FROM_LEVEL },
        limit: 'bids',
        needsPayments: true,
      },
      schema: {
        summary: 'Bid on a card or a box',
        description:
          `A promise to buy one copy for this amount, for ${BID_HOURS} hours. When a seller accepts it, ` +
          'the card is charged at once and nobody asks again, so say all of this before you send it: the seller ' +
          'chooses the copy, also one with a low serial number or a weak autograph. That seller learns the ' +
          'name when they accept, and the address after the payment. Everyone else sees the bid from ' +
          'shownFrom on, and the name only when isAnonymous is false. To change an open bid, send all of ' +
          'it with replacesBidId. Other terms make a new bid. The same terms give the old one its full ' +
          'time and this payment method, and answer 200. The same clientId again changes nothing and ' +
          'answers 200. A 400 is /paymentMethodId unknown (list the cards again), /slab required (with a ' +
          'card), /slab not_for_a_box or /slab/grade not_a_grade. A 404 means that not everyone can find ' +
          'the card or box, for example because nobody shows a copy any more: an open bid for it can then ' +
          'only be withdrawn. Or replacesBidId is no bid of yours for the same thing. A 409 is one of ' +
          'bid_open (send the change with its id), bid_closed (the bid to replace is over, perhaps ' +
          'because a seller has accepted it: load it again), mixed_names (your open bids are all with ' +
          'your name or all without it: withdraw the others first. The last one can also be changed with ' +
          'replacesBidId), listed_for_less (someone sells it for this or less: show the listing in ' +
          'details, /itemId), own_item (a seller that you belong to has published one), no_barcode, ' +
          'address_required (PUT /me/address first), too_small and too_large (a card cannot pay this), ' +
          'pay_first (a purchase of yours waits for another card: GET /deals), bids_paused ' +
          `(${unpaidLimit} purchases of yours within ${unpaidDays} days were not paid: you can bid again when ` +
          `the older ones are ${unpaidDays} days old), too_many_bids and bids_too_high (withdraw one first).`,
        tags,
        body: z.strictObject({
          clientId: idSchema.optional().describe('An id that the app makes'),
          replacesBidId: idSchema.optional().describe('Your open bid for the same thing'),
          cardId: idSchema.optional().describe('This or sealedProductId'),
          sealedProductId: idSchema.optional(),
          slab: z
            .strictObject({ grader: z.enum(GRADERS), grade: z.string().max(40) })
            .optional()
            .describe('Required with a card, and only then. The bid is for exactly this grade'),
          amountCents: centsSchema.min(1),
          isAnonymous: z.boolean().describe('Always ask the person'),
          paymentMethodId: paymentMethodIdSchema.describe('The saved card to pay with'),
        }),
        response: { 200: bidSchema, 201: bidSchema, ...refusals },
      },
    },
    async (req, reply) => {
      const person = accountOf(req);
      await checkBidCard(db, payments, person, req.body);
      const { bidId, isNew } = await withTransaction(pool, (tx) => placeBid(tx, person, req.body));
      return reply.code(isNew ? 201 : 200).send(await loadBid(db, person.id, bidId));
    },
  );

  app.get(
    '/bids',
    {
      config: { access: { who: 'account' } },
      schema: {
        summary: 'List your bids',
        description: 'The newest first. For the next page, send "next" as "after".',
        tags,
        querystring: z.strictObject({ tab: z.enum(['open', 'closed']), ...page }),
        response: { 200: z.object({ bids: z.array(bidSchema), next }) },
      },
    },
    (req) => listBids(db, accountOf(req).id, req.query),
  );

  app.post(
    '/bids/:bidId/withdraw',
    {
      config: { access: { who: 'account' } },
      schema: {
        summary: 'Take back a bid',
        description:
          `From now on nobody can accept it. Others can still see it: ${BIDS_CHANGE}. Sending it again ` +
          'changes nothing. A 409 is bid_closed: load your bids again. A seller has accepted it, its time ' +
          'is up, or a later bid of yours has taken its place and is still open.',
        tags,
        params,
        response: { 200: bidSchema, ...refusals },
      },
    },
    async (req) => {
      const person = accountOf(req);
      const { bidId } = req.params;
      await withTransaction(pool, (tx) => withdrawBid(tx, person, bidId));
      return loadBid(db, person.id, bidId);
    },
  );

  app.post(
    '/bids/:bidId/accept',
    {
      config: {
        access: { who: 'seller_member', minLevel: 1 },
        limit: 'bidAnswers', // so that nobody can measure anything with many tries
        needsPayments: true,
      },
      schema: {
        summary: 'Sell an item to a bidder',
        description:
          'The card of the bidder is charged at once, and the item is held for them until it is paid: ' +
          'follow "sale" in the answer. You pay for shipping. Sending it again changes nothing. A block of ' +
          'yours does not stop a bid: you see who it is afterwards, and can cancel the sale. But accepting ' +
          'shows the name, so a sale counts when the seller cancels it, does not send the card, or sells it ' +
          `to someone else at the table. After ${givenUpLimit} of them within ${givenUpDays} days no bid ` +
          `can be accepted until the older ones are ${givenUpDays} days old, so say this first. A sale ` +
          'whose payment has failed does not count, whoever ends it, and ends by itself when the bidder ' +
          'does not pay in time (payBy). When the bidder pays at the table after all, send the id of this ' +
          `offer as offerId to POST /items/{id}/mark-sold: the first ${atTableLimit} of these within ` +
          `${givenUpDays} days do not count. A 409 is one of other_card (the item is another card or ` +
          `grade), removed (${REMOVED}), on_hold (someone has it on hold: take another one, or wait), ` +
          `not_sold_online (${NOT_SOLD_ONLINE}), above_price (it costs less than the bid: raise its price ` +
          'first), accepting_paused (too many sales from bids have come to nothing, as above. Offers still ' +
          'work), own_bid (you can only withdraw it), bidder_not_ready (we do not say why, and it can also ' +
          `be over already. Try another bid, or load the list again later: ${BIDS_CHANGE}) and bid_closed ` +
          '(it is over: load the bids again).',
        tags,
        params,
        body: z.strictObject({ itemId: idSchema }),
        response: { 200: offerSchema, ...refusals },
      },
    },
    async (req) => {
      const person = accountOf(req);
      const { bidId } = req.params;
      const offerId = await withTransaction(pool, (tx) =>
        acceptBid(tx, jobs, person, bidId, req.body.itemId),
      );
      const onUnavailable = (error: unknown) => reportError(error, { requestId: req.id });
      const [offer] = await loadOffers({ db, storage, onUnavailable }, person, [offerId]);
      if (offer === undefined) throw noSuch('offer');
      return offer;
    },
  );

  app.get(
    '/seller/bids',
    {
      config: { access: { who: 'seller_member' } },
      schema: {
        summary: 'List the bids for what you have',
        description:
          'The highest first, for everything that you have not sold, also when it is private. They are the ' +
          `bids that everyone sees, so one can be over already: ${BIDS_CHANGE}. Your own are missing. For the ` +
          'next page, send "next" as "after".',
        tags,
        querystring: z.strictObject({
          sellerId: idSchema
            .optional()
            .describe('Required for someone who belongs to several sellers'),
          itemId: idSchema.optional().describe('Only the bids for this item of yours'),
          ...page,
        }),
        response: {
          200: z.object({
            bids: z.array(sellerBidSchema),
            total: z.int().describe('On all pages'),
            next,
          }),
          404: errorBodySchema,
        },
      },
    },
    async (req) => {
      const membership = membershipOf(req, req.query.sellerId);
      return listBidsForSeller(db, accountOf(req), membership, req.query);
    },
  );
};

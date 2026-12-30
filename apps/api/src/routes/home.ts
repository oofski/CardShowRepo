import { businessConfig } from '@app/config';
import { createDatabase } from '@app/db';
import { SPORTS } from '@app/domain';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { offerSchema } from '../deal-views.ts';
import { errorBodySchema } from '../errors.ts';
import { centsSchema, idSchema, showSchema } from '../fields.ts';
import { loadWaiting, loadWalk } from '../home.ts';
import { loadWanted } from '../wanted.ts';
import { listingSchema } from './listings.ts';
import { threadSchema } from './messages.ts';
import type { PhotoRouteOptions } from './photos.ts';
import { saleSchema } from './sales.ts';

const { home, shows, wanted } = businessConfig;
const account = { access: { who: 'account' } } as const;

const waitingSchema = z
  .object({
    count: z
      .int()
      .describe(
        'The number for the menu: all that waits for this person as a buyer and for their own collection. The offers and ' +
          'holds in offers, the purchases in sales and the conversations in threads, also those that are not in the lists',
      ),
    offers: z
      .array(offerSchema)
      .describe(
        `At most ${home.offers}, the one that ends first on top: by expiresAt while it is open, by hold.expiresAt after ` +
          'that, by sale.payBy for a payment. As a buyer: offers that the seller has countered, what is on hold for them ' +
          'at a booth or from a collection, and purchases whose payment has failed (sale.problem). For cards of their own ' +
          'collection: offers to answer, and cards on hold for somebody else (canBeDone). A purchase that is being paid ' +
          'is not in it, and nothing about a shop',
      ),
    sales: z
      .array(saleSchema)
      .describe(
        `Purchases where they have to do something: a card to send back. At most ${home.sales}, and none as long as ` +
          'nobody can pay online',
      ),
    threads: z
      .array(
        threadSchema.extend({
          unread: z
            .int()
            .describe('How many messages they have not read. lastMessage is the last one'),
        }),
      )
      .describe(
        `Conversations with messages that they have not read, the last one first, at most ${home.threads}: as a buyer, ` +
          'and about cards of their own collection. A conversation is read with POST /notifications/read and its id as about',
      ),
    theirs: z
      .object({
        count: z.int(),
        offers: z.array(offerSchema).describe(`The ${home.theirs} that end first`),
      })
      .describe(
        'Their own open offers, that wait for the other side: as a buyer, and what they have countered for a card of ' +
          'their collection. Not in count',
      ),
    inShop: z
      .int()
      .describe(
        'Only how much waits in the shops that they own or work for: offers to answer, sales with something to do, and ' +
          'conversations with unread messages. Not in count, and 0 without a shop',
      ),
    shows: z
      .array(showSchema)
      .describe(
        'All shows that are on now. When none is on, only the next one. A cancelled one never',
      ),
  })
  .meta({ id: 'Waiting' });

const walkSchema = z
  .object({
    cards: z
      .array(
        z.object({
          followId: idSchema.nullable().describe('null = they do not follow it'),
          wantIds: z
            .array(idSchema)
            .describe('Which entries of their want list it fits. Empty = they only follow it'),
          maxPriceCents: centsSchema
            .nullable()
            .describe(
              'The most that they would pay by these entries: "Want list, up to". null = any price, or no entry fits',
            ),
          listing: listingSchema.describe(
            'With all booths where it is. The one at this show has the show of the request',
          ),
        }),
      )
      .describe(
        `By the number of the booth, those without a number last, at most ${shows.cardsToWalkTo}. Each item once, also ` +
          'when they both follow it and look for it. What is on hold is missing, also for them: see holds',
      ),
    holds: z
      .array(offerSchema)
      .describe(
        'What is on hold for them at this show, the one that ends first on top. When its seller is at two shows now, only ' +
          'GET /me/waiting has it, without a booth',
      ),
  })
  .meta({ id: 'ShowList' });

const steps = wanted.steps.slice(0, 5).map((step) => `${step}+`);
const wantedSchema = z
  .object({
    wantedBy: z
      .int()
      .describe(
        `At least so many different people look for this card in this grade, or for any copy of it: show "${steps[0]}". It is ` +
          `never exact, only the step that they have reached (${steps.join(', ')} and so on), and a card that fewer than ` +
          `${wanted.steps[0]} people look for is not in the list. Only people with a confirmed email address and phone, and ` +
          'the people behind one shop count as one, and none who sell this card. Never who, and never what they would pay',
      ),
    listing: listingSchema.describe(
      'The cheapest copy that somebody can buy now, with its photo. Its card and slab are those that people want. A heart ' +
        'follows this copy',
    ),
    lowestCents: centsSchema.describe('What this copy costs, so the lowest price in this grade'),
    highestBidCents: centsSchema
      .nullable()
      .describe('In this grade, as of the last full hour. null = nobody bids, or it has no slab'),
    soldIn30Days: z
      .int()
      .optional()
      .describe(
        `Online, in this grade: today and the ${wanted.days - 1} days before, in UTC. Missing below ${wanted.fromSales}`,
      ),
    priceChangeBps: z
      .int()
      .optional()
      .describe(
        `How the price has moved, in hundredths of a percent: 840 is +8.4%. It compares the middle of what was paid in ` +
          `these ${wanted.days} days with the middle of the ${wanted.days} days before, by the newest sale of each seller. ` +
          `Missing with fewer than ${wanted.changeFromSellers} sellers in one of the two, and always without a slab`,
      ),
  })
  .meta({ id: 'WantedCard' });

/** What the first page of the app and the page of a show ask for (D76). */
export const homeRoutes: FastifyPluginAsyncZod<Omit<PhotoRouteOptions, 'jobs'>> = async (
  app,
  { pool, storage, reportError },
) => {
  const db = createDatabase(pool);
  const viewsFor = (req: FastifyRequest) => ({
    db,
    storage,
    onUnavailable: (error: unknown) => reportError(error, { requestId: req.id }),
  });

  app.get(
    '/me/waiting',
    {
      config: account,
      schema: {
        summary: 'Show what waits for you',
        description:
          'For the first page of the app and the number in its menu, all at once. Ask again when the number of unread ' +
          'news changes, and every 10 seconds while an offer or a hold at a booth runs. Everything in it opens and is ' +
          'answered like the same thing in GET /deals, /sales, /threads and /shows.',
        tags: ['Home'],
        response: { 200: waitingSchema },
      },
    },
    (req) => loadWaiting(viewsFor(req), accountOf(req)),
  );

  app.get(
    '/shows/:showId/mine',
    {
      config: account,
      schema: {
        summary: 'List what you look for at a show',
        description:
          'The own list for a walk from booth to booth: what you follow and what fits your want list, as long as you can ' +
          'have it there now, also when it says Ask me or Coming soon. Not from sellers that you have blocked or work ' +
          'for. Both lists are empty for a show that is over or cancelled.',
        tags: ['Home'],
        params: z.object({ showId: idSchema }),
        response: {
          200: walkSchema,
          404: errorBodySchema.describe('There is no such show'),
        },
      },
    },
    (req) => loadWalk(viewsFor(req), accountOf(req), req.params.showId),
  );

  app.get(
    '/cards/wanted',
    {
      config: { access: { who: 'anyone' } },
      schema: {
        summary: 'List what people want',
        description:
          `At most ${wanted.cards} cards that somebody can buy now, those that the most people look for first. Empty with ` +
          `fewer than ${wanted.fromCards} such cards, and as long as we have not told people that we count: then show new ` +
          'cards, and call them new. The people are counted once at each full hour, and only by what they have put on ' +
          'their want list since we said so. The answer is the same for everybody, so leave out what the person follows.',
        tags: ['Home'],
        querystring: z.strictObject({ sport: z.enum(SPORTS).optional() }),
        response: { 200: z.object({ cards: z.array(wantedSchema) }) },
      },
    },
    (req) => loadWanted(viewsFor(req), req.query.sport),
  );
};

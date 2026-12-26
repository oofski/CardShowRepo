import { createDatabase, type JobSender } from '@app/db';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import {
  adminCardSchema,
  CARD_STATES,
  correctAdminCard,
  joinCards,
  listAdminCards,
  listedCardSchema,
  loadAdminCard,
} from '../admin-cards.ts';
import { errorBodySchema } from '../errors.ts';
import { cardInputSchema } from '../fields.ts';

const tags = ['Admin'];
const admin = { access: { who: 'admin' } } as const;
const params = z.object({ cardId: z.uuid().toLowerCase() });
const OLD_NAME =
  'Ask "Is there also a card with the old name?" true: there is one, such as the base card of a parallel, or the ' +
  'same card of another year. false: there is none, the name was a mistake. When nobody is sure, true is the ' +
  'careful answer: a want that is moved by mistake cannot be brought back. true also frees the names of cards that ' +
  'were joined to this one before.';
const BUSY = 'busy (people are adding this card at the moment: try again)';

/** Correcting and joining cards of the catalog, for admins. */
export const adminCardRoutes: FastifyPluginAsyncZod<{ pool: Pool; jobs: JobSender }> = async (
  app,
  { pool, jobs },
) => {
  const db = createDatabase(pool);

  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.get(
    '/admin/cards',
    {
      config: admin,
      schema: {
        summary: 'List cards of the catalog',
        description:
          'The newest first. typed: only what a seller typed in and nobody has checked. What a seller has never ' +
          'published is not there. The words of "q" work as in GET /cards. For the next page, send "next" as ' +
          '"after".',
        tags,
        querystring: z.strictObject({
          state: z.enum(CARD_STATES),
          q: z.string().max(200).optional(),
          after: z.string().max(100).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(30),
        }),
        response: {
          200: z.object({ cards: z.array(listedCardSchema), next: z.string().nullable() }),
        },
      },
    },
    (req) => listAdminCards(db, req.query),
  );

  app.get(
    '/admin/cards/:cardId',
    {
      config: admin,
      schema: {
        summary: 'Look at a card, and at others that could be the same',
        tags,
        params,
        response: { 200: adminCardSchema, 404: errorBodySchema },
      },
    },
    (req) => loadAdminCard(db, req.params.cardId),
  );

  app.patch(
    '/admin/cards/:cardId',
    {
      config: admin,
      schema: {
        summary: 'Correct a card, or confirm it',
        description:
          'Send the whole card: what you leave out is empty or not known from then on. The same card as it is only ' +
          'says that it was checked, and gives it its number back when the card of a list has left that. When the text changes by more than capitals and accents, the open offers ' +
          'and bids for it are closed. When it becomes another card, send oldNameExists. Without it the answer is a ' +
          '400 for /oldNameExists required, and nothing has changed: ask, and send it again. Whoever has the card ' +
          'on their want list has it there under its new name, unless there is a card with the old name too. ' +
          'Each entry of a list still tells an item only once. A 409 is same_card: another card has this name ' +
          `already, and details has its id, so join the two. Or ${BUSY}.`,
        tags,
        params,
        body: cardInputSchema.extend({
          oldNameExists: z
            .boolean()
            .optional()
            .describe(
              `${OLD_NAME} With true all want lists stay as they are. With false whoever looks for the old name ` +
                'looks for this card from then on. Required for another sport, year, brand, set, insert, number, ' +
                'variation or parallel, and for another player of a card without a number. Otherwise the number ' +
                'says which card it is, and the wants go along',
            ),
        }),
        response: { 200: adminCardSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { cardId } = req.params;
      await correctAdminCard(pool, jobs, accountOf(req).id, cardId, req.body);
      return loadAdminCard(db, cardId);
    },
  );

  app.post(
    '/admin/cards/:cardId/join',
    {
      config: admin,
      schema: {
        summary: 'Join a card to another one that is the same',
        description:
          'The answer is the other card. All items and bids go over to it, and the old link gives it too. The open ' +
          'bids for this card end, and so do open offers when the two have another text. oldNameExists says what ' +
          'the old name means from then on. With false it means the other card: the wants go over too, whoever ' +
          'looked for this card is told of the items of the other one, and someone who has both on their want list ' +
          'keeps one. Whoever adds an item or a want with the old name gets the other card, and is asked first when ' +
          'the cards have a number and another player. With true the old name is free for a card of its own: wants ' +
          'stay as they are, and whoever types it does not get the other card. The search with "q" finds only the ' +
          'name of the other card. Only a person with access to the database can undo it, so show both cards and ' +
          'ask first. The same again changes nothing, also with the other answer. A 404 is either of the two. A ' +
          `409 is same_card (it is itself), or ${BUSY}.`,
        tags,
        params,
        body: z.strictObject({
          intoCardId: z.uuid().toLowerCase(),
          oldNameExists: z
            .boolean()
            .describe(
              `${OLD_NAME} When both have the same number and differ in the player at most, as after a list has taken ` +
                'the number of a card, it goes as with false whatever you send: the number says which card it is',
            ),
        }),
        response: { 200: adminCardSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { intoCardId } = req.body;
      await joinCards(pool, db, jobs, accountOf(req).id, req.params.cardId, req.body);
      return loadAdminCard(db, intoCardId);
    },
  );
};

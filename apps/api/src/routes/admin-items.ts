import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import {
  adminItemSchema,
  adminRatingSchema,
  loadAdminItem,
  loadAdminRating,
} from '../admin-items.ts';
import { errorBodySchema } from '../errors.ts';
import { idSchema } from '../fields.ts';
import { noSuchItem } from '../items.ts';
import {
  findListedItem,
  findRater,
  outcomeNoteSchema,
  refuseOwnCase,
  removeItem,
  removeRating,
  withdrawRemoval,
  wordsSchema,
} from '../moderation.ts';
import type { PhotoRouteOptions } from './photos.ts';

const tags = ['Admin'];
const admin = { access: { who: 'admin' } } as const;
const INSPECTION_HOURS = businessConfig.windows.inspectionMinutes / 60;
const params = z.object({ itemId: idSchema });
const OWN_CASE =
  'own_case: it is yours, or you work with the seller, bought it or have reported it, so another admin has to ' +
  'do it';

/** Taking an item or a rating down, for admins. */
export const adminItemRoutes: FastifyPluginAsyncZod<PhotoRouteOptions> = async (
  app,
  { pool, storage, jobs, reportError },
) => {
  const db = createDatabase(pool);
  const show = (req: FastifyRequest, itemId: string) =>
    loadAdminItem(
      { db, storage, onUnavailable: (error) => reportError(error, { requestId: req.id }) },
      itemId,
    );
  async function refuseOwnItem(adminId: string, itemId: string): Promise<void> {
    const item = await findListedItem(db, itemId);
    if (item === undefined) throw noSuchItem();
    await refuseOwnCase(db, adminId, { subject: 'item', id: itemId, personId: item.personId });
  }

  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.get(
    '/admin/items/:itemId',
    {
      config: admin,
      schema: {
        summary: 'Look at an item',
        description:
          'Also one that was public once and is private, sold or taken down now. One that never was is 404. When ' +
          'its seller has made it private, all that it is stays private too: title, card, sealedProduct, slab, ' +
          'serial and price are null, and photos, flags and sameCert are empty. What people saw is in the ' +
          '"listing" of each report. One that we have taken down shows what it was at that moment, whatever the ' +
          `seller has changed since. A 409 is ${OWN_CASE}.`,
        tags,
        params,
        response: { 200: adminItemSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { itemId } = req.params;
      await refuseOwnItem(accountOf(req).id, itemId);
      return show(req, itemId);
    },
  );

  app.post(
    '/admin/items/:itemId/removal',
    {
      config: admin,
      schema: {
        summary: 'Take an item down',
        description:
          'Nobody can find it any more, and its open offers are closed. The seller gets a notice, keeps the item, ' +
          'can correct it and can answer once, but cannot publish it. A hold or a sale that runs goes on, but the ' +
          'seller is not paid before an admin has decided, and the buyer cannot take a dispute back. The sale comes ' +
          `to GET /admin/disputes ${INSPECTION_HOURS} hours after the delivery, unless the buyer reports a problem ` +
          'before that: then it comes there once the seller contests it or has not answered in time. A sale that ' +
          `was completed before, because those ${INSPECTION_HOURS} hours were over, is not stopped: the seller is ` +
          'paid, and only a refund at Stripe stops that. When it is down already, nothing changes, nothing is sent, ' +
          `and the answer is 200. A 409 is ${OWN_CASE}.`,
        tags,
        params,
        body: z.strictObject(wordsSchema),
        response: {
          200: adminItemSchema,
          201: adminItemSchema,
          404: errorBodySchema,
          409: errorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const { itemId } = req.params;
      const { id: adminId } = accountOf(req);
      await refuseOwnItem(adminId, itemId);
      const { isNew } = await withTransaction(pool, (tx) =>
        removeItem(tx, adminId, itemId, req.body),
      );
      return reply.code(isNew ? 201 : 200).send(await show(req, itemId));
    },
  );

  app.delete(
    '/admin/items/:itemId/removal',
    {
      config: admin,
      schema: {
        summary: 'Put an item back',
        description:
          'It stays private until the seller publishes it, and the notice is taken back. A 409 is not_removed, ' +
          `already_decided (another admin was first: load the item again), or ${OWN_CASE}.`,
        tags,
        params,
        body: z.strictObject({ note: outcomeNoteSchema }),
        response: { 200: adminItemSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { itemId } = req.params;
      const { id: adminId } = accountOf(req);
      await refuseOwnItem(adminId, itemId);
      await withTransaction(pool, (tx) =>
        withdrawRemoval(tx, jobs, adminId, itemId, req.body.note),
      );
      return show(req, itemId);
    },
  );

  app.post(
    '/admin/ratings/:ratingId/removal',
    {
      config: admin,
      schema: {
        summary: 'Take a rating down',
        description:
          'For an insult or personal data, never because it is bad. It counts for nothing any more, and whoever ' +
          'wrote it gets a notice and can answer once. To put it back, withdraw the notice, also before they have ' +
          'answered: POST /admin/notices/{noticeId}/decision with removal.noticeId. When it is down already, ' +
          'nothing changes, nothing is sent, and the answer is 200. A 409 is own_case: you are on one of the two sides of ' +
          'the sale or have reported it, so another admin has to do it.',
        tags,
        params: z.object({ ratingId: idSchema }),
        body: z.strictObject(wordsSchema),
        response: {
          200: adminRatingSchema,
          201: adminRatingSchema,
          404: errorBodySchema,
          409: errorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const { ratingId: id } = req.params;
      const { id: adminId } = accountOf(req);
      const personId = await findRater(db, id);
      await refuseOwnCase(db, adminId, { subject: 'rating', id, personId });
      const { isNew } = await withTransaction(pool, (tx) =>
        removeRating(tx, adminId, id, req.body),
      );
      return reply.code(isNew ? 201 : 200).send(await loadAdminRating(db, id));
    },
  );
};

import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import { createDatabase, disputeEvidence, type Transaction, withTransaction } from '@app/db';
import { uploadKey } from '@app/domain';
import { PHOTO_TYPES } from '@app/providers';
import { eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { type Actor, type DisputedDeal, type Locked, lockDeal } from '../aftercare.ts';
import type { ViewDependencies } from '../deal-views.ts';
import { ANSWERS, answerDispute, REPORTED, reportProblem, withdrawDispute } from '../disputes.ts';
import { errorBodySchema } from '../errors.ts';
import {
  addEvidence,
  evidenceSchema,
  finishEvidence,
  loadEvidence,
  viewEvidence,
} from '../evidence.ts';
import { idSchema, textSchema } from '../fields.ts';
import { findDispute, findSide, loadSaleDetails, saleDetailSchema } from '../sale-details.ts';
import type { MoneyRouteOptions } from './money-options.ts';

const tags = ['Disputes'];
// Without a level: whoever is in a deal must be able to defend themselves.
const party = { access: { who: 'account' } } as const;
const ofSale = z.object({ saleId: idSchema });
const ofPhoto = z.object({ saleId: idSchema, evidenceId: idSchema });
const ofDispute = z.object({ disputeId: idSchema });
const note = textSchema(businessConfig.disputes.noteLength);
const ANSWER_DAYS = businessConfig.windows.disputeAnswerMinutes / 60 / 24;
const INSPECTION_HOURS = businessConfig.windows.inspectionMinutes / 60;

export const disputeRoutes: FastifyPluginAsyncZod<MoneyRouteOptions> = async (
  app,
  { pool, storage, jobs, reportError },
) => {
  const db = createDatabase(pool);
  const viewsFor = (req: FastifyRequest): ViewDependencies => ({
    db,
    storage,
    onUnavailable: (error) => reportError(error, { requestId: req.id }),
  });
  const show = (req: FastifyRequest, saleId: string) =>
    loadSaleDetails(viewsFor(req), accountOf(req), saleId);
  /** Lets someone do something with a dispute, while nobody else can change it. */
  async function change(
    req: FastifyRequest,
    disputeId: string,
    work: (tx: Transaction, deal: Locked<DisputedDeal>, actor: Actor) => Promise<void>,
  ) {
    const account = accountOf(req);
    const { saleId, you } = await findDispute(db, account, disputeId);
    await withTransaction(pool, async (tx) => {
      const { dispute, ...deal } = await lockDeal(tx, saleId);
      if (dispute === undefined) throw new Error('The dispute is gone');
      await work(tx, { ...deal, dispute }, { id: account.id, you });
    });
    return show(req, saleId);
  }

  app.post(
    '/sales/:saleId/evidence',
    {
      config: { ...party, limit: 'photos' },
      schema: {
        summary: 'Add a photo for a dispute',
        description:
          'Answers with a link. Make the picture smaller on the phone first (1600 pixels on its long ' +
          'side), send it with PUT and the content type, and then call "uploaded". The other side sees it ' +
          'once there is a dispute. A 409 is one of too_many_photos and sale_over (load the sale again).',
        tags,
        params: ofSale,
        body: z.strictObject({
          contentType: z.enum(PHOTO_TYPES),
          bytes: z.int().min(1).max(businessConfig.photos.uploadBytes),
        }),
        response: {
          201: z.object({
            photo: evidenceSchema,
            upload: z.object({
              method: z.literal('PUT'),
              url: z.url().describe('For one upload, within two hours'),
              headers: z.record(z.string(), z.string()),
            }),
          }),
          404: errorBodySchema,
          409: errorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const { saleId } = req.params;
      const { id } = accountOf(req);
      const { you } = await findSide(db, accountOf(req), saleId);
      // The link first: when the storage is down, a try must not take one of the places.
      const evidenceId = randomUUID();
      const url = await storage.createUploadLink(uploadKey(evidenceId));
      const photo = await withTransaction(pool, async (tx) =>
        addEvidence(tx, await lockDeal(tx, saleId), { id, you }, evidenceId),
      );
      const headers = { 'content-type': req.body.contentType };
      return reply.code(201).send({
        photo: viewEvidence(photo),
        upload: { method: 'PUT' as const, url, headers },
      });
    },
  );

  app.post(
    '/sales/:saleId/evidence/:evidenceId/uploaded',
    {
      config: { ...party, limit: 'photos' },
      schema: {
        summary: 'Say that a photo for a dispute is uploaded',
        description:
          'Only whoever has added it. A worker then checks it, within seconds. Look at the sale again to ' +
          'see the result. A 409 is one of not_uploaded (send the file again, with the same link) and ' +
          'sale_over: the photo is not needed any more.',
        tags,
        params: ofPhoto,
        response: { 200: evidenceSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { saleId, evidenceId } = req.params;
      const { id } = accountOf(req);
      await findSide(db, accountOf(req), saleId);
      const key = uploadKey(evidenceId);
      const isThere = (await storage.createViewLinks([key], 60)).has(key); // none for a file that is missing
      await withTransaction(pool, async (tx) =>
        finishEvidence(tx, jobs, await lockDeal(tx, saleId), id, { evidenceId, isThere }),
      );
      const { onUnavailable } = viewsFor(req);
      const isThis = eq(disputeEvidence.id, evidenceId);
      const [photo] = await loadEvidence(db, storage, isThis, onUnavailable);
      if (photo === undefined) throw new Error('The photo is gone');
      return photo;
    },
  );

  app.post(
    '/sales/:saleId/dispute',
    {
      config: party,
      schema: {
        summary: 'Report a problem with a card',
        description:
          `Only the buyer, once for each sale. The seller then has ${ANSWER_DAYS} days to answer. Every reason but ` +
          'not_received needs a photo that was uploaded before. After not_received the buyer can still ' +
          'send one of the other three, once: the parcel came, and something is wrong with it. The same ' +
          'reason again changes nothing and answers 200. A 409 is one of not_shipped, photo_required (add ' +
          'a photo first), too_early (its details have the time from which not_received is possible), ' +
          'already_received (the buyer has said that it is there: offer the other reasons), dispute_open ' +
          `(show the one that there is), too_late (the ${INSPECTION_HOURS} hours or the sale are over) and not_your_turn ` +
          '(you are the seller).',
        tags,
        params: ofSale,
        body: z.strictObject({
          reason: z.enum(REPORTED),
          note: note.describe('For the seller, and for an admin when the two do not agree'),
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
        reportProblem(tx, jobs, await lockDeal(tx, saleId), { id, you }, req.body),
      );
      return reply.code(isNew ? 201 : 200).send(await show(req, saleId));
    },
  );

  app.post(
    '/disputes/:disputeId/answer',
    {
      config: party,
      schema: {
        summary: 'Answer a dispute',
        description:
          'Only the seller. refund: the buyer gets everything back and keeps the card. return: the same, ' +
          'after the card has come back. Then the buyer sees the address of the owner of the seller ' +
          'account, so tell the seller first. contest: an admin decides, and a note is required. After 3 ' +
          'days without an answer an admin decides too, and until then the seller can still answer. The ' +
          'same answer again changes nothing. A 409 is one of address_required (the owner has to add an ' +
          'address), not_returnable (it never came, or it was asked for once already: offer the other two ' +
          'answers), not_your_turn and dispute_closed (load the sale again).',
        tags,
        params: ofDispute,
        body: z
          .strictObject({
            answer: z.enum(ANSWERS),
            note: note.optional().describe('The buyer reads it. Required to contest'),
          })
          .refine((body) => body.answer !== 'contest' || body.note !== undefined, {
            path: ['note'],
          }),
        response: { 200: saleDetailSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    (req) =>
      change(req, req.params.disputeId, (tx, deal, actor) =>
        answerDispute(tx, jobs, deal, actor, req.body),
      ),
  );

  app.post(
    '/disputes/:disputeId/withdraw',
    {
      config: party,
      schema: {
        summary: 'Take back a dispute',
        description:
          'Only the buyer. All is well, and the seller gets the money. This is final, so ask the person ' +
          'first. The same again changes nothing. A 409 is one of not_yours (we are checking this sale ' +
          'ourselves, so it goes on: load the sale again, and say no more than that), return_sent (the card has gone back, so only the seller or an admin can end it), ' +
          'dispute_closed (load the sale again) and not_your_turn (you are the seller).',
        tags,
        params: ofDispute,
        response: { 200: saleDetailSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    (req) =>
      change(req, req.params.disputeId, (tx, deal, actor) =>
        withdrawDispute(tx, jobs, deal, actor),
      ),
  );
};

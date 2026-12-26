import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import { isReasonFor, REPORT_REASONS } from '@app/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { listBlocks, removeBlock } from '../blocks.ts';
import { blockPerson } from '../contacts.ts';
import { errorBodySchema } from '../errors.ts';
import { handleSchema, publicSellerSchema, textSchema } from '../fields.ts';
import { loadThread } from '../messages.ts';
import { addReport, subjectOf } from '../reports.ts';

const blockSchema = z
  .object({ id: z.uuid(), person: publicSellerSchema, createdAt: z.date() })
  .meta({ id: 'Block' });
const reportSchema = z.object({ id: z.uuid(), createdAt: z.date() }).meta({ id: 'Report' });

const account = { access: { who: 'account' } } as const;

/** What people can do against others. It needs no confirmed phone number, unlike writing. */
export const safetyRoutes: FastifyPluginAsyncZod<{ pool: Pool }> = async (app, { pool }) => {
  const db = createDatabase(pool);

  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.post(
    '/blocks',
    {
      config: account,
      schema: {
        summary: 'Block the other side of a conversation',
        description:
          'It is between two people, for all their conversations and in both directions. Neither can ' +
          'write or make offers to the other, and their open offers are closed. A hold stays. The other ' +
          'one is not told. When staff block a buyer, the block belongs to the owner.',
        tags: ['Blocks'],
        body: z.strictObject({ threadId: z.uuid() }),
        response: {
          200: blockSchema.describe('There was one already'),
          201: blockSchema,
          404: errorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const { sides, view } = await loadThread(db, accountOf(req), req.body.threadId);
      const { buyerId, ownerId } = sides;
      const people =
        view.you === 'buyer'
          ? { blockerId: buyerId, blockedId: ownerId }
          : { blockerId: ownerId, blockedId: buyerId };
      const { block, isNew } = await withTransaction(pool, (tx) =>
        blockPerson(tx, { actorId: accountOf(req).id, ...people }),
      );
      const { id, createdAt } = block;
      return reply.code(isNew ? 201 : 200).send({ id, person: view.other, createdAt });
    },
  );

  app.get(
    '/blocks',
    {
      config: account,
      schema: {
        summary: 'List whom you have blocked',
        description: 'For the owner of a seller account, also whom their staff have blocked.',
        tags: ['Blocks'],
        response: { 200: z.object({ blocks: z.array(blockSchema) }) },
      },
    },
    async (req) => ({ blocks: await listBlocks(db, accountOf(req).id) }),
  );

  app.delete(
    '/blocks/:blockId',
    {
      config: account,
      schema: {
        summary: 'Take back a block',
        description:
          'Only whoever it belongs to. The offers that it closed stay closed, and a block from the other ' +
          'side stays too.',
        tags: ['Blocks'],
        params: z.object({ blockId: z.uuid() }),
        response: { 204: z.null(), 404: errorBodySchema },
      },
    },
    async (req, reply) => {
      await withTransaction(pool, (tx) => removeBlock(tx, accountOf(req).id, req.params.blockId));
      return reply.code(204).send(null);
    },
  );

  app.post(
    '/reports',
    {
      config: account,
      schema: {
        summary: 'Report an item, a message, a person or a rating',
        description:
          'Name one of itemId, messageId, handle and ratingId: an item that is public, a message that the ' +
          'other side wrote to you, a person, or a rating that is about a seller or about you. An admin looks at ' +
          'every report, and nothing happens by itself. The reported person is not told, and you do not hear what ' +
          'came of it: say so once. wrong_card and gone are only for an item, impersonation only for a person. A ' +
          '409 is own_content (it is yours, or of the seller you work for), or too_many_reports: they can report ' +
          'more once we have looked at some.',
        tags: ['Reports'],
        body: z
          .strictObject({
            itemId: z.uuid().toLowerCase().optional(),
            messageId: z.uuid().toLowerCase().optional(),
            handle: handleSchema.optional(),
            ratingId: z.uuid().toLowerCase().optional(),
            reason: z.enum(REPORT_REASONS),
            note: textSchema(businessConfig.messages.reportNoteLength)
              .optional()
              .describe('Required for the reason other'),
          })
          .refine(
            ({ itemId, messageId, handle, ratingId }) =>
              [itemId, messageId, handle, ratingId].filter((target) => target !== undefined)
                .length === 1,
          )
          .refine(({ reason, ...target }) => isReasonFor(reason, subjectOf(target)), {
            path: ['reason'],
          })
          .refine(({ reason, note }) => reason !== 'other' || note !== undefined, {
            path: ['note'],
          }),
        response: {
          200: reportSchema.describe('You have an open one about the same thing'),
          201: reportSchema,
          404: errorBodySchema,
          409: errorBodySchema,
        },
      },
    },
    async (req, reply) => {
      const { reason, note, ...target } = req.body;
      const { report, isNew } = await withTransaction(pool, (tx) =>
        addReport(tx, accountOf(req), target, { reason, note }),
      );
      return reply.code(isNew ? 201 : 200).send(report);
    },
  );
};

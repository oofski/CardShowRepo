import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import { DEAL_SIDES } from '@app/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf, answererOf } from '../access.ts';
import { errorBodySchema } from '../errors.ts';
import { idSchema, publicSellerSchema, textSchema } from '../fields.ts';
import {
  listMessages,
  listThreads,
  loadMessage,
  loadThread,
  THREAD_CURSOR,
  writeAboutItem,
  writeMessage,
} from '../messages.ts';
import { inWords } from '../openapi.ts';

const { routes: limits } = businessConfig.limits;

const messageSchema = z
  .object({
    id: idSchema,
    number: z.int().describe('1, 2, 3 in each conversation'),
    from: z.enum(DEAL_SIDES),
    writtenBy: publicSellerSchema
      .nullable()
      .describe('Who of the seller wrote it. Only the side of the seller sees this'),
    body: z
      .string()
      .describe(
        'Plain text as someone typed it, never HTML. Show line breaks, and do not make links clickable',
      ),
    sentAt: z.date(),
  })
  .meta({ id: 'Message' });

export const threadSchema = z
  .object({
    id: idSchema,
    itemId: idSchema
      .nullable()
      .describe('null for the buyer when the item is not public any more, or canWrite is false'),
    about: z.string().describe('What the item was when the conversation began'),
    you: z.enum(DEAL_SIDES).describe('Which side you are on'),
    other: publicSellerSchema.describe('The other side: the seller, or the buyer'),
    canWrite: z
      .boolean()
      .describe('false = neither side can write or make offers any more. Nobody learns why'),
    isBlockedByYou: z.boolean().describe('Your side has blocked the other one'),
    lastMessage: messageSchema.nullable().describe('null = there is only an offer so far'),
  })
  .meta({ id: 'Thread' });

const draft = {
  body: textSchema(businessConfig.messages.maxLength).describe('Plain text, on several lines'),
  clientId: idSchema
    .optional()
    .describe('An id of your own. The same one again adds nothing, and answers 200'),
};
export const MAX_NUMBER = 2_147_483_647; // what the database can compare
const number = z.coerce.number().int().min(0).max(MAX_NUMBER).optional();
const limitOf = (usual: number) => z.coerce.number().int().min(1).max(100).default(usual);

const threadParams = z.object({ threadId: idSchema });
const tags = ['Messages'];
const account = { access: { who: 'account' } } as const;
const verified = { access: { who: 'account', minLevel: 1 } } as const;
const refusals = { 404: errorBodySchema, 409: errorBodySchema };

export const messageRoutes: FastifyPluginAsyncZod<{ pool: Pool }> = async (app, { pool }) => {
  const db = createDatabase(pool);

  app.post(
    '/threads',
    {
      config: { ...verified, limit: 'conversations' },
      schema: {
        summary: 'Write to a seller about an item',
        description:
          'Only the buyer can begin a conversation, about an item that is public now. There is one for ' +
          'each buyer and item, so a second message lands in the first one. But every call counts as a new ' +
          `conversation, also the same message again, and one person has ${inWords(limits.conversations)}. So ` +
          'send every further message with POST /threads/{threadId}/messages, which takes ' +
          `${inWords(limits.messages)}. A 409 is own_item (they belong to ` +
          'this seller, so show no button for it) or contact_closed: the two cannot write to each other any ' +
          'more. When the item is not public any more, a message that is ' +
          'sent again gets 404 too, although the first one may have arrived. So before you say that it was ' +
          'not sent, look for it in the list of conversations, and not by itemId: for a buyer that finds ' +
          'only public items.',
        tags,
        body: z.strictObject({ itemId: idSchema, ...draft }),
        response: {
          200: z.object({ thread: threadSchema, message: messageSchema }),
          201: z.object({ thread: threadSchema, message: messageSchema }),
          ...refusals,
        },
      },
    },
    async (req, reply) => {
      const { itemId, ...text } = req.body;
      const { threadId, messageId, isNew } = await withTransaction(pool, (tx) =>
        writeAboutItem(tx, accountOf(req), itemId, text),
      );
      const { view } = await loadThread(db, accountOf(req), threadId);
      const message = await loadMessage(db, messageId, view.you);
      return reply.code(isNew ? 201 : 200).send({ thread: view, message });
    },
  );

  app.get(
    '/threads',
    {
      config: account,
      schema: {
        summary: 'List conversations',
        description:
          'The last message first, and only those with a message. It waits for you when lastMessage.from ' +
          'is not you. For the next page, send "next" as "after". A conversation with a new message ' +
          'moves to the first page meanwhile.',
        tags,
        querystring: z.strictObject({
          side: z.enum(['buying', 'selling']).describe('As a buyer, or for a seller'),
          sellerId: idSchema
            .optional()
            .describe(
              'Only for selling. Required for someone who belongs to several sellers. Whoever keeps a collection without ' +
                'a shop finds what people write about its cards with collection.sellerId of GET /me',
            ),
          itemId: idSchema.optional(),
          after: z.string().regex(THREAD_CURSOR).optional(),
          limit: limitOf(30),
        }),
        response: {
          200: z.object({ threads: z.array(threadSchema), next: z.string().nullable() }),
          404: errorBodySchema,
        },
      },
    },
    async (req) => {
      const { side, sellerId: wanted, itemId, after, limit } = req.query;
      const sellerId = side === 'selling' ? answererOf(req, wanted).sellerId : undefined;
      return listThreads(db, accountOf(req), { sellerId, itemId, after, limit });
    },
  );

  app.get(
    '/threads/:threadId/messages',
    {
      config: account,
      schema: {
        summary: 'Read a conversation',
        description:
          'In the order they were written. Without before and after: the last ones. For older ones send ' +
          'the lowest number as before, and for news the highest as after.',
        tags,
        params: threadParams,
        querystring: z
          .strictObject({ before: number, after: number, limit: limitOf(50) })
          .refine(({ before, after }) => before === undefined || after === undefined),
        response: {
          200: z.object({
            thread: threadSchema,
            messages: z.array(messageSchema),
            isMore: z.boolean().describe('There are more in the direction that you asked for'),
          }),
          404: errorBodySchema,
        },
      },
    },
    async (req) => {
      const { view } = await loadThread(db, accountOf(req), req.params.threadId);
      const { before, after, limit } = req.query;
      return { thread: view, ...(await listMessages(db, view, { before, after, limit })) };
    },
  );

  app.post(
    '/threads/:threadId/messages',
    {
      config: { ...verified, limit: 'messages' },
      schema: {
        summary: 'Answer in a conversation',
        description:
          'A message cannot be changed or deleted, and changes no offer. contact_closed: the two cannot ' +
          'write to each other any more.',
        tags,
        params: threadParams,
        body: z.strictObject(draft),
        response: { 200: messageSchema, 201: messageSchema, ...refusals },
      },
    },
    async (req, reply) => {
      const { sides, view } = await loadThread(db, accountOf(req), req.params.threadId);
      const { messageId, isNew } = await withTransaction(pool, (tx) =>
        writeMessage(tx, sides, accountOf(req).id, req.body),
      );
      return reply.code(isNew ? 201 : 200).send(await loadMessage(db, messageId, view.you));
    },
  );
};

import { businessConfig } from '@app/config';
import { createDatabase, withTransaction } from '@app/db';
import { NOTICE_KINDS, REPORT_REASONS } from '@app/domain';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { Pool } from 'pg';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { errorBodySchema } from '../errors.ts';
import { textSchema } from '../fields.ts';
import { answerNotice, listNotices, loadNotice } from '../notices.ts';

export const noticeSchema = z
  .object({
    id: z.uuid(),
    kind: z
      .enum(NOTICE_KINDS)
      .describe('What we have done. warning: nothing yet. suspended: the account is locked'),
    reason: z.enum(REPORT_REASONS),
    note: z.string().describe('From us, as plain text'),
    item: z
      .object({ id: z.uuid(), title: z.string() })
      .nullable()
      .describe('Only with item_removed. null also when the seller has deleted it since'),
    rating: z
      .object({
        stars: z.int(),
        comment: z.string().nullable(),
        itemTitle: z.string().describe('What was sold'),
      })
      .nullable()
      .describe(
        'Only with rating_removed: what the person had written, so that they know which one it was',
      ),
    createdAt: z.date(),
    canAnswer: z.boolean().describe('Once'),
    answer: z.object({ text: z.string(), at: z.date() }).nullable(),
    outcome: z
      .object({
        kept: z
          .boolean()
          .describe(
            'true: it stays as it is. false: we have taken it back. An item then stays private until ' +
              'the seller publishes it again',
          ),
        note: z.string().nullable(),
        at: z.date(),
      })
      .nullable()
      .describe('null = nobody has decided about an answer yet'),
  })
  .meta({ id: 'Notice' });

const tags = ['Notices'];
const evenSuspended = { access: { who: 'account', evenSuspended: true } } as const;

/** What an admin has decided about someone, and their answer. Also for suspended people. */
export const noticeRoutes: FastifyPluginAsyncZod<{ pool: Pool }> = async (app, { pool }) => {
  const db = createDatabase(pool);

  app.addHook('onRequest', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
  });

  app.get(
    '/me/notices',
    {
      config: evenSuspended,
      schema: {
        summary: 'Read what we have decided about you',
        description:
          'Newest first. For the next page, send "next" as "after". This route and the one for the answer also ' +
          'work for someone who is suspended. All others then answer 403 account_suspended: show these ' +
          'notices.',
        tags,
        querystring: z.strictObject({
          after: z.string().max(100).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(30),
        }),
        response: {
          200: z.object({ notices: z.array(noticeSchema), next: z.string().nullable() }),
        },
      },
    },
    (req) => listNotices(db, accountOf(req).id, req.query),
  );

  app.post(
    '/me/notices/:noticeId/answer',
    {
      config: evenSuspended,
      schema: {
        summary: 'Answer a notice',
        description:
          'Once, and the answer cannot be changed: ask before you send it. An admin reads it and decides, see ' +
          'outcome. The same text again changes nothing. A 409 is already_answered, or notice_over: we have ' +
          'taken it back. Load the notices again after either.',
        tags,
        params: z.object({ noticeId: z.uuid().toLowerCase() }),
        body: z.strictObject({ text: textSchema(businessConfig.moderation.answerLength) }),
        response: { 200: noticeSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    (req) =>
      withTransaction(pool, async (tx) => {
        const { noticeId } = req.params;
        await answerNotice(tx, accountOf(req).id, noticeId, req.body.text);
        return loadNotice(tx, noticeId);
      }),
  );
};

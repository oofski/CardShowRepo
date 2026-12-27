import { createDatabase, withTransaction } from '@app/db';
import { DEAL_SIDES } from '@app/domain';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { accountOf } from '../access.ts';
import { alarmAboutAdmin } from '../accounts.ts';
import {
  adminNoticeSchema,
  listAnswers,
  loadAdminNotice,
  refuseOwnNotice,
} from '../admin-notices.ts';
import {
  caseSchema,
  decideCase,
  DECISIONS,
  findCase,
  listCases,
  loadCase,
  MOST_REPORTS,
  readConversation,
  reportCaseSchema,
  writeDownCase,
} from '../admin-reports.ts';
import { errorBodySchema } from '../errors.ts';
import { idSchema, publicSellerSchema } from '../fields.ts';
import { decideNotice, outcomeNoteSchema, wordsSchema } from '../moderation.ts';
import { MAX_NUMBER } from './messages.ts';
import type { PhotoRouteOptions } from './photos.ts';

const tags = ['Admin'];
const admin = { access: { who: 'admin' } } as const;
const adminAction = { ...admin, limit: 'adminActions' } as const;
const params = z.object({ reportId: idSchema });
const page = z.strictObject({
  after: idSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
const OWN_CASE =
  'own_case: you have reported it, are reported yourself, work with that person, or are one of the two sides of ' +
  'the conversation or the sale. Another admin has to do it';

/** What people have reported and what they answer, for admins. */
export const adminReportRoutes: FastifyPluginAsyncZod<PhotoRouteOptions> = async (
  app,
  { pool, storage, jobs, reportError },
) => {
  const db = createDatabase(pool);
  const viewsFor = (req: FastifyRequest) => ({
    db,
    storage,
    onUnavailable: (error: unknown) => reportError(error, { requestId: req.id }),
  });

  app.get(
    '/admin/reports',
    {
      config: admin,
      schema: {
        summary: 'List what is reported',
        description:
          'One line for each thing with an open report, the oldest first. For the next page, send "next" as ' +
          '"after".',
        tags,
        querystring: page,
        response: {
          200: z.object({ cases: z.array(reportCaseSchema), next: z.string().nullable() }),
        },
      },
    },
    (req) => listCases(db, accountOf(req).id, req.query),
  );

  app.get(
    '/admin/reports/:reportId',
    {
      config: admin,
      schema: {
        summary: 'Look at a case',
        description:
          'All reports about the same thing, with their notes, and the thing as it is now. It is written down who ' +
          `looked. A 409 is ${OWN_CASE}.`,
        tags,
        params,
        response: { 200: caseSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { id: adminId } = accountOf(req);
      const report = await findCase(db, adminId, req.params.reportId);
      await withTransaction(pool, (tx) => writeDownCase(tx, adminId, report.id));
      return loadCase(viewsFor(req), report);
    },
  );

  app.get(
    '/admin/reports/:reportId/conversation',
    {
      config: admin,
      schema: {
        summary: 'Read the conversation of a reported message',
        description:
          'Only when the message alone is not enough to decide: it is private, and it is written down who has read ' +
          'it. It ends at the moment of the last open report. The last messages come first, in their order. For ' +
          'those before them, send the number of the first one as "before". A 409 is not_a_message, ' +
          `already_decided (no report about this message is open), or ${OWN_CASE}.`,
        tags,
        params,
        querystring: z.strictObject({
          before: z.coerce.number().int().positive().max(MAX_NUMBER).optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
        }),
        response: {
          200: z.object({
            about: z.string().describe('What the item was when the conversation began'),
            messages: z.array(
              z.object({
                number: z.int(),
                from: z.enum(DEAL_SIDES),
                writer: publicSellerSchema,
                body: z.string(),
                sentAt: z.date(),
              }),
            ),
            isMore: z.boolean().describe('There are earlier ones'),
          }),
          404: errorBodySchema,
          409: errorBodySchema,
        },
      },
    },
    async (req) => {
      const { id: adminId } = accountOf(req);
      const report = await findCase(db, adminId, req.params.reportId);
      return withTransaction(pool, (tx) => readConversation(tx, adminId, report, req.query));
    },
  );

  const reportIds = z
    .array(idSchema)
    .min(1)
    .max(MOST_REPORTS)
    .describe(
      'The open reports that the admin has seen, all of this case. A case never shows more',
    );
  app.post(
    '/admin/reports/:reportId/decision',
    {
      config: adminAction,
      schema: {
        summary: 'Decide a case',
        description:
          'none: there was nothing to do. remove: takes the item or the rating down, like the route for it. warn: ' +
          'only a notice. suspend: locks the person out. All but none send the person a notice with your reason ' +
          'and note, and never with who has reported them. But remove for what is down already, and suspend for ' +
          'someone who is suspended already, only close the reports as right: nothing new is sent, and nobody ' +
          'reads your words. To tell the person something more, use warn. Only the reports that you name are closed, so one that came in meanwhile stays ' +
          'open. The same again changes nothing. A 409 is already_decided (load the case again), not_removable (a ' +
          `message, a person, or an item that is deleted), or ${OWN_CASE}.`,
        tags,
        params,
        body: z.discriminatedUnion('decision', [
          z.strictObject({ reportIds, decision: z.literal('none') }),
          z.strictObject({
            reportIds,
            decision: z.enum(DECISIONS).exclude(['none']),
            ...wordsSchema,
          }),
        ]),
        response: { 200: caseSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { id: adminId } = accountOf(req);
      const report = await findCase(db, adminId, req.params.reportId);
      const isAdminOut = await withTransaction(pool, async (tx) => {
        const isOut = await decideCase(tx, jobs, adminId, report, req.body);
        await writeDownCase(tx, adminId, report.id); // the answer shows the whole case
        return isOut;
      });
      if (isAdminOut) alarmAboutAdmin(reportError, req.id);
      return loadCase(viewsFor(req), report);
    },
  );

  app.get(
    '/admin/notices',
    {
      config: admin,
      schema: {
        summary: 'List the answers that wait for a decision',
        description:
          'The oldest answer first. "kind" says what to open next to each one: whoever decides needs to see what ' +
          'it is about. For the next page, send "next" as "after".',
        tags,
        querystring: page.extend({ status: z.literal('answered').default('answered') }),
        response: {
          200: z.object({ notices: z.array(adminNoticeSchema), next: z.string().nullable() }),
        },
      },
    },
    (req) => listAnswers(db, accountOf(req).id, req.query),
  );

  app.post(
    '/admin/notices/:noticeId/decision',
    {
      config: adminAction,
      schema: {
        summary: 'Decide about an answer',
        description:
          'keep: it stays as it is. withdraw: takes back what was done, so an item or a rating is put back and a ' +
          'suspended person is active again. Withdrawing also works before the person has answered, and after ' +
          'keep. The person reads your note. The same decision again of the same admin changes nothing. A 409 is ' +
          'not_answered (only for keep), already_decided (load the list again), or own_case: you are a part of ' +
          'this case, see isYours.',
        tags,
        params: z.object({ noticeId: idSchema }),
        body: z.strictObject({
          decision: z.enum(['keep', 'withdraw']),
          note: outcomeNoteSchema,
        }),
        response: { 200: adminNoticeSchema, 404: errorBodySchema, 409: errorBodySchema },
      },
    },
    async (req) => {
      const { noticeId } = req.params;
      const { id: adminId } = accountOf(req);
      await refuseOwnNotice(db, adminId, noticeId);
      await withTransaction(pool, (tx) => decideNotice(tx, jobs, adminId, noticeId, req.body));
      return loadAdminNotice(db, adminId, noticeId);
    },
  );
};

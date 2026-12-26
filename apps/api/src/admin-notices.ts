import { type Database, notices, users } from '@app/db';
import { NOTICE_KINDS, NOTICE_STATES, REPORT_REASONS } from '@app/domain';
import { and, asc, desc, eq, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import { adminRatingSchema, loadAdminRatings } from './admin-items.ts';
import { idSchema, publicSellerSchema } from './fields.ts';
import { adminPerson, adminPersonSchema, isOwnCase, ownCase } from './moderation.ts';
import { noSuchNotice, viewNotice } from './notices.ts';

type Reader = Pick<Database, 'select' | '$count'>;

/** For a query with notices. One that comes from a report belongs to whoever is a part of that report too. */
const isOwnNotice = (adminId: string) => {
  const about = {
    subject: sql`case notices.kind when 'item_removed' then 'item' when 'rating_removed' then 'rating' else 'person' end`,
    id: sql`coalesce(notices.item_id, notices.rating_id, notices.user_id)`,
    personId: sql`notices.user_id`,
  };
  const report = {
    subject: sql`closed.subject`,
    id: sql`closed.subject_id`,
    personId: sql`closed.reported_user_id`,
  };
  return sql<boolean>`(${isOwnCase(adminId, about)} or exists (select from app.reports closed
    where closed.notice_id = notices.id and ${isOwnCase(adminId, report)}))`;
};

/**
 * For a query with notices. Only a report that was closed in the transaction that sent the notice has led to it, and
 * both have the time of that transaction. One that is closed later, about something that was done already, names the
 * same notice, and can be about anything.
 */
const reportId = sql<string | null>`(select closed.id from app.reports closed
  where closed.notice_id = notices.id and closed.closed_at = notices.created_at
  order by closed.created_at, closed.id limit 1)`;

/** A notice as an admin sees it: with whom it is for, who has sent and decided it, and what it is about. */
export const adminNoticeSchema = z
  .object({
    id: idSchema,
    kind: z
      .enum(NOTICE_KINDS)
      .describe(
        'What to open next to it. item_removed: GET /admin/items/{itemId} with item.id. rating_removed: ' +
          'nothing, "rating" has it. warning and suspended: the case of reportId, or GET /admin/users/{handle} ' +
          'when there is none. Each kind can have a reportId, with what people have reported',
      ),
    reason: z.enum(REPORT_REASONS),
    note: z.string().nullable(),
    item: z.object({ id: idSchema, title: z.string() }).nullable(),
    rating: adminRatingSchema.nullable().describe('Only with rating_removed'),
    reportId: idSchema
      .nullable()
      .describe(
        'A report that led to it. GET /admin/reports/{reportId} opens the case, also when it is closed. ' +
          'null = an admin did it without deciding a report',
      ),
    person: adminPersonSchema,
    sentBy: publicSellerSchema,
    status: z
      .enum(NOTICE_STATES)
      .describe('sent: not answered yet. answered: it waits for a decision. kept and withdrawn'),
    createdAt: z.date(),
    answer: z.object({ text: z.string(), at: z.date() }).nullable(),
    outcome: z
      .object({
        kept: z.boolean(),
        note: z.string().nullable(),
        at: z.date(),
        by: publicSellerSchema.nullable(),
      })
      .nullable(),
    isYours: z
      .boolean()
      .describe(
        'You are a part of this case. Then note, rating, reportId, answer and the note of the outcome are null, ' +
          'and you cannot decide',
      ),
  })
  .meta({ id: 'AdminNotice' });

const senders = alias(users, 'sender');
const deciders = alias(users, 'decider');

async function readNotices(
  db: Reader,
  adminId: string,
  { where, orderBy, limit }: { where: SQL | undefined; orderBy: SQL[]; limit: number },
): Promise<z.input<typeof adminNoticeSchema>[]> {
  const rows = await db
    .select({
      notice: notices,
      person: adminPerson,
      sentBy: { handle: senders.handle, displayName: senders.displayName },
      by: { handle: deciders.handle, displayName: deciders.displayName },
      reportId,
      isYours: isOwnNotice(adminId),
    })
    .from(notices)
    .innerJoin(users, eq(users.id, notices.userId))
    .innerJoin(senders, eq(senders.id, notices.madeBy))
    .leftJoin(deciders, eq(deciders.id, notices.decidedBy))
    .where(where)
    .orderBy(...orderBy)
    .limit(limit);
  const ratingIds = rows.flatMap(({ notice: { ratingId } }) => (ratingId === null ? [] : ratingId));
  const rated = await loadAdminRatings(db, ratingIds);
  return rows.map(({ notice, person, sentBy, by, isYours, ...about }) => {
    const { canAnswer: _canAnswer, note, answer, outcome, ...view } = viewNotice(notice);
    return {
      ...view,
      rating: isYours ? null : (rated.get(notice.ratingId ?? '') ?? null),
      reportId: isYours ? null : about.reportId,
      status: notice.status,
      person,
      sentBy,
      note: isYours ? null : note,
      answer: isYours ? null : answer,
      outcome: outcome && { ...outcome, note: isYours ? null : outcome.note, by },
      isYours,
    };
  });
}

/** The answers that wait for a decision, the oldest first. */
export async function listAnswers(
  db: Reader,
  adminId: string,
  { after, limit }: { after?: string | undefined; limit: number },
) {
  const { answeredAt, id, status } = notices;
  const rows = await readNotices(db, adminId, {
    where: and(
      eq(status, 'answered'),
      after === undefined
        ? undefined
        : // The last one of a page can have been decided since.
          sql`(${answeredAt}, ${id}) > (select last.answered_at, last.id from app.notices last where last.id = ${after})`,
    ),
    orderBy: [asc(answeredAt), asc(id)],
    limit: limit + 1,
  });
  const page = rows.slice(0, limit);
  return { notices: page, next: rows.length > limit ? (page.at(-1)?.id ?? null) : null };
}

/** The last ones that a person has got. */
export const listNoticesOf = (db: Reader, adminId: string, userId: string, limit: number) =>
  readNotices(db, adminId, {
    where: eq(notices.userId, userId),
    orderBy: [desc(notices.createdAt), desc(notices.id)],
    limit,
  });

export async function loadAdminNotice(db: Reader, adminId: string, noticeId: string) {
  const where = eq(notices.id, noticeId);
  const [notice] = await readNotices(db, adminId, { where, orderBy: [], limit: 1 });
  if (notice === undefined) throw noSuchNotice();
  return notice;
}

/** Nobody decides about an answer in their own case. */
export async function refuseOwnNotice(db: Reader, adminId: string, noticeId: string) {
  if ((await loadAdminNotice(db, adminId, noticeId)).isYours) throw ownCase();
}

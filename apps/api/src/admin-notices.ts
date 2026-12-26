import { type Database, notices, users } from '@app/db';
import { NOTICE_KINDS, NOTICE_STATES, REPORT_REASONS } from '@app/domain';
import { and, asc, desc, eq, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import { publicSellerSchema } from './fields.ts';
import { adminPerson, adminPersonSchema, isOwnCase, ownCase } from './moderation.ts';
import { noSuchNotice, viewNotice } from './notices.ts';

type Reader = Pick<Database, 'select'>;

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

/** A notice as an admin sees it: with whom it is for, and who has sent and decided it. */
export const adminNoticeSchema = z
  .object({
    id: z.uuid(),
    kind: z.enum(NOTICE_KINDS),
    reason: z.enum(REPORT_REASONS),
    note: z.string().nullable(),
    item: z.object({ id: z.uuid(), title: z.string() }).nullable(),
    ratingId: z.uuid().nullable(),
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
        'You are a part of this case. Then note, answer and the note of the outcome are null, and you cannot decide',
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
      isYours: isOwnNotice(adminId),
    })
    .from(notices)
    .innerJoin(users, eq(users.id, notices.userId))
    .innerJoin(senders, eq(senders.id, notices.madeBy))
    .leftJoin(deciders, eq(deciders.id, notices.decidedBy))
    .where(where)
    .orderBy(...orderBy)
    .limit(limit);
  return rows.map(({ notice, person, sentBy, by, isYours }) => {
    const { canAnswer: _canAnswer, note, answer, outcome, ...view } = viewNotice(notice);
    return {
      ...view,
      ratingId: notice.ratingId,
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

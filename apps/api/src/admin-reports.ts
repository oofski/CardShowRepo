import {
  type Database,
  isInShownCollection,
  items,
  type JobSender,
  messages,
  reports,
  threads,
  type Transaction,
  users,
  writeAudit,
} from '@app/db';
import {
  DEAL_SIDES,
  type DealSide,
  FOUND_REASONS,
  isRemovable,
  REPORT_DECISIONS,
  REPORT_REASONS,
  REPORT_SUBJECTS,
  type ReportDecision,
} from '@app/domain';
import { and, asc, desc, eq, inArray, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { findSuspension, moderateUser } from './accounts.ts';
import {
  adminItemSchema,
  adminRatingSchema,
  loadAdminItem,
  loadAdminRating,
  sameCertsSchema,
} from './admin-items.ts';
import { conflict } from './aftercare.ts';
import type { ViewDependencies } from './deal-views.ts';
import { describeItems } from './deals.ts';
import { badField, HttpError } from './errors.ts';
import { idSchema, publicSellerSchema } from './fields.ts';
import {
  adminPerson,
  adminPersonSchema,
  findListedItem,
  isOwnCase,
  refuseOwnCase,
  removeItem,
  removeRating,
} from './moderation.ts';
import { sendNotice, type Words } from './notices.ts';

type Reader = Pick<Database, 'select' | '$count'>;
type ReportRow = typeof reports.$inferSelect;

/** As many as a case shows, one decision takes: with two of them the person would be warned twice. */
export const MOST_REPORTS = 1_000;

const reasonSchema = z.enum([...REPORT_REASONS, ...FOUND_REASONS]);

/** One reported thing in the list, however many people have reported it. */
export const reportCaseSchema = z
  .object({
    reportId: idSchema.describe('The first open report. It opens the case'),
    subject: z.enum(REPORT_SUBJECTS),
    reasons: z.array(reasonSchema).describe('Empty when isYours'),
    people: z.int().describe('How many have an open report about it'),
    foundByUs: z.boolean().describe('Our own check has found it'),
    since: z.date(),
    about: adminPersonSchema.describe(
      'The owner of the seller account, or who wrote the message or the rating',
    ),
    title: z
      .string()
      .nullable()
      .describe('Of an item. null when it is deleted or private now: its reports say what it was'),
    isYours: z.boolean().describe('You are a part of this case. Another admin has to look at it'),
  })
  .meta({ id: 'ReportCase' });

/** What waits for an admin, the oldest first. Nothing private: opening one is written down. */
export async function listCases(
  db: Reader,
  adminId: string,
  { after, limit }: { after?: string | undefined; limit: number },
) {
  const { subject, subjectId, reportedUserId, reporterId, createdAt, id } = reports;
  const since = sql<Date>`min(${createdAt})`.mapWith(createdAt);
  const reportId = sql<string>`(array_agg(${id} order by ${createdAt}, ${id}))[1]`;
  const about = {
    subject: sql`${subject}`,
    id: sql`${subjectId}`,
    personId: sql`${reportedUserId}`,
  };
  const rows = await db
    .select({
      reportId,
      subject,
      subjectId,
      reasons: sql<ReportRow['reason'][]>`array_agg(distinct ${reports.reason})`,
      people: sql<number>`count(${reporterId})::int`,
      foundByUs: sql<boolean>`bool_or(${reporterId} is null)`,
      since,
      about: adminPerson,
      isYours: isOwnCase(adminId, about),
    })
    .from(reports)
    .innerJoin(users, eq(users.id, reportedUserId))
    .where(isNull(reports.closedAt))
    .groupBy(subject, subjectId, reportedUserId, users.id)
    .having(
      after === undefined
        ? undefined
        : // The last one of a page can have been decided since.
          sql`(${since}, ${reportId}) > (select last.created_at, last.id from app.reports last where last.id = ${after})`,
    )
    .orderBy(asc(since), asc(reportId))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const itemIds = page.flatMap((row) => (row.subject === 'item' ? row.subjectId : []));
  // Its seller can have made something of a private one that nobody has seen.
  const isShown = and(
    inArray(items.id, itemIds),
    or(ne(items.visibility, 'private'), isInShownCollection()),
  );
  const shown = await db.select({ id: items.id }).from(items).where(isShown);
  const known = await describeItems(
    db,
    shown.map(({ id: itemId }) => itemId),
  );
  return {
    cases: page.map((row) => ({
      ...row,
      reasons: row.isYours ? [] : row.reasons,
      title: known.get(row.subjectId)?.title ?? null,
    })),
    next: rows.length > limit ? (page.at(-1)?.reportId ?? null) : null,
  };
}

/** What a report is about. An admin who is a part of it neither looks nor decides. */
export async function findCase(db: Reader, adminId: string, reportId: string): Promise<ReportRow> {
  const [report] = await db.select().from(reports).where(eq(reports.id, reportId));
  if (report === undefined) throw new HttpError(404, 'not_found', 'There is no such report');
  const { subject, subjectId: id, reportedUserId: personId } = report;
  await refuseOwnCase(db, adminId, { subject, id, personId });
  return report;
}

const isAbout = ({ subject, subjectId }: Pick<ReportRow, 'subject' | 'subjectId'>) =>
  and(eq(reports.subject, subject), eq(reports.subjectId, subjectId));

export const DECISIONS = ['none', 'remove', 'warn', 'suspend'] as const;
type Decision = (typeof DECISIONS)[number];
const RESULT: Record<Decision, ReportDecision> = {
  none: 'none',
  remove: 'removed',
  warn: 'warned',
  suspend: 'suspended',
};

const personNowSchema = adminPersonSchema.extend({ createdAt: z.date() });
const messageNowSchema = z.object({
  from: z.enum(DEAL_SIDES),
  body: z.string(),
  sentAt: z.date(),
  about: z.string().describe('What the item was when the conversation began'),
});
export const caseSchema = z
  .object({
    subject: z.enum(REPORT_SUBJECTS),
    about: adminPersonSchema,
    reports: z
      .array(
        z.object({
          id: idSchema,
          reason: reasonSchema,
          note: z.string().nullable(),
          listing: z
            .record(z.string(), z.unknown())
            .nullable()
            .describe(
              'What everyone saw of the item, the person or the rating at that moment. Of our own check: ' +
                'otherItemId, the item that this one looks like. null for a message, which never changes',
            ),
          reporter: publicSellerSchema
            .extend({
              decided: z.int().describe('How many of their reports were decided'),
              upheld: z.int().describe('How many of those led to something'),
            })
            .nullable()
            .describe('null = our own check'),
          createdAt: z.date(),
          decision: z.enum(REPORT_DECISIONS).nullable(),
          decidedAt: z.date().nullable(),
        }),
      )
      .describe(
        `All about this one thing, ${MOST_REPORTS} at most: the open ones first, then those that are decided, ` +
          'each the oldest first',
      ),
    now: z
      .discriminatedUnion('subject', [
        adminItemSchema.omit({ sameCert: true }).extend({ subject: z.literal('item') }),
        messageNowSchema.extend({ subject: z.literal('message') }),
        personNowSchema.extend({ subject: z.literal('person') }),
        adminRatingSchema.extend({ subject: z.literal('rating') }),
      ])
      .nullable()
      .describe('The thing as it is now. null = the seller has deleted the item'),
    sameCert: sameCertsSchema,
    decisions: z
      .array(z.enum(DECISIONS))
      .describe('What is possible. Empty when no report is open'),
  })
  .meta({ id: 'AdminCase' });

/** All that helps to decide. */
export async function loadCase(
  views: Omit<ViewDependencies, 'db'> & { db: Reader },
  which: ReportRow,
): Promise<z.input<typeof caseSchema>> {
  const { db } = views;
  const [about] = await db
    .select(adminPerson)
    .from(users)
    .where(eq(users.id, which.reportedUserId));
  if (about === undefined) throw new Error('A report about nobody');
  const rows = await db
    .select({
      report: reports,
      reporter: { handle: users.handle, displayName: users.displayName },
      decided: sql<number>`(select count(*)::int from app.reports theirs
        where theirs.reporter_id = ${users.id} and theirs.closed_at is not null)`,
      upheld: sql<number>`(select count(*)::int from app.reports theirs
        where theirs.reporter_id = ${users.id} and theirs.decision <> 'none')`,
    })
    .from(reports)
    .leftJoin(users, eq(users.id, reports.reporterId))
    .where(isAbout(which))
    .orderBy(desc(isNull(reports.closedAt)), asc(reports.createdAt), asc(reports.id))
    .limit(MOST_REPORTS);
  const { now, sameCert } = await loadSubject(views, which);
  const isOpen = rows.some(({ report }) => report.closedAt === null);
  return {
    subject: which.subject,
    about,
    reports: rows.map(({ report, reporter, decided, upheld }) => ({
      id: report.id,
      reason: report.reason,
      note: report.note,
      listing: report.listing,
      reporter: reporter && { ...reporter, decided, upheld },
      createdAt: report.createdAt,
      decision: report.decision,
      decidedAt: report.closedAt,
    })),
    now,
    sameCert,
    decisions: isOpen
      ? DECISIONS.filter((one) => one !== 'remove' || (isRemovable(which.subject) && now !== null))
      : [],
  };
}

type Subject = Pick<z.input<typeof caseSchema>, 'now' | 'sameCert'>;

async function loadSubject(
  views: Omit<ViewDependencies, 'db'> & { db: Reader },
  { subject, subjectId }: ReportRow,
): Promise<Subject> {
  const { db } = views;
  switch (subject) {
    case 'item': {
      if ((await findListedItem(db, subjectId)) === undefined) return { now: null, sameCert: [] };
      const { sameCert, ...item } = await loadAdminItem(views, subjectId);
      return { now: { subject, ...item }, sameCert };
    }
    case 'message': {
      const { message, from, about } = await readMessage(db, subjectId);
      const { body, createdAt: sentAt } = message;
      return { now: { subject, from, body, sentAt, about }, sameCert: [] };
    }
    case 'person': {
      const columns = { ...adminPerson, createdAt: users.createdAt };
      const [person] = await db.select(columns).from(users).where(eq(users.id, subjectId));
      return { now: person === undefined ? null : { subject, ...person }, sameCert: [] };
    }
    case 'rating':
      return { now: { subject, ...(await loadAdminRating(db, subjectId)) }, sameCert: [] };
  }
}

const from = sql<DealSide>`case when ${messages.senderId} = ${threads.buyerId} then 'buyer' else 'seller' end`;

async function readMessage(db: Reader, messageId: string) {
  const [found] = await db
    .select({ message: messages, from, about: threads.about })
    .from(messages)
    .innerJoin(threads, eq(threads.id, messages.threadId))
    .where(eq(messages.id, messageId));
  if (found === undefined) throw new Error('A message is never deleted');
  return found;
}

export const writeDownCase = (tx: Transaction, adminId: string, reportId: string): Promise<void> =>
  writeAudit(tx, {
    actorId: adminId,
    action: 'report.read',
    entity: 'report',
    entityId: reportId,
  });

/**
 * The conversation of a reported message, for as long as a report about it is open, and up to the moment of the last
 * one: what the two wrote after that is nobody's business. It is written down who has read it.
 */
export async function readConversation(
  tx: Transaction,
  adminId: string,
  which: ReportRow,
  { before, limit }: { before?: number | undefined; limit: number },
) {
  if (which.subject !== 'message') {
    throw conflict('not_a_message', 'Only a report about a message has a conversation');
  }
  const [last] = await tx
    .select({ createdAt: reports.createdAt })
    .from(reports)
    .where(and(isAbout(which), isNull(reports.closedAt)))
    .orderBy(desc(reports.createdAt))
    .limit(1);
  if (last === undefined) throw alreadyDecided();
  const { message, about } = await readMessage(tx, which.subjectId);
  const { threadId } = message;
  const rows = await tx
    .select({
      number: messages.number,
      from,
      writer: { handle: users.handle, displayName: users.displayName },
      body: messages.body,
      sentAt: messages.createdAt,
    })
    .from(messages)
    .innerJoin(threads, eq(threads.id, messages.threadId))
    .innerJoin(users, eq(users.id, messages.senderId))
    .where(
      and(
        eq(messages.threadId, threadId),
        lte(messages.createdAt, last.createdAt),
        before === undefined ? undefined : lt(messages.number, before),
      ),
    )
    .orderBy(desc(messages.number))
    .limit(limit + 1);
  await writeAudit(tx, {
    actorId: adminId,
    action: 'thread.read',
    entity: 'thread',
    entityId: threadId,
    after: { reportId: which.id },
  });
  return { about, messages: rows.slice(0, limit).toReversed(), isMore: rows.length > limit };
}

const alreadyDecided = () =>
  conflict('already_decided', 'Another decision was first. Load the case again');

export type CaseDecision = { reportIds: string[] } & (
  | { decision: 'none' }
  | ({ decision: Exclude<Decision, 'none'> } & Words)
);

/**
 * Decides exactly the reports that the admin has seen. One that came in meanwhile stays open, because nobody has
 * read it. The same again by the same admin changes nothing.
 *
 * @returns the same as moderateUser().
 */
export async function decideCase(
  tx: Transaction,
  jobs: JobSender,
  adminId: string,
  which: ReportRow,
  decision: CaseDecision,
): Promise<boolean> {
  const isNamed = inArray(reports.id, decision.reportIds);
  const rows = await tx
    .select()
    .from(reports)
    .where(and(isNamed, isAbout(which)))
    .orderBy(asc(reports.id))
    .for('update');
  if (rows.length < new Set(decision.reportIds).size) {
    throw badField('/reportIds', 'not_about_this');
  }
  const result = RESULT[decision.decision];
  if (rows.some(({ closedAt }) => closedAt !== null)) {
    const isRepeated = rows.every((row) => row.decision === result && row.decidedBy === adminId);
    if (isRepeated) return false;
    throw alreadyDecided();
  }
  const { noticeId, isAdminOut = false } = await act(tx, jobs, adminId, which, decision);
  await tx
    .update(reports)
    .set({ closedAt: sql`now()`, decision: result, decidedBy: adminId, noticeId })
    .where(isNamed);
  await writeAudit(
    tx,
    rows.map(({ id }) => ({
      actorId: adminId,
      action: 'report.decided',
      entity: 'report' as const,
      entityId: id,
      after: { decision: result, noticeId },
    })),
  );
  return isAdminOut;
}

/** Does what was decided, and gives back what the person was told. When it is done already they hear nothing new. */
async function act(
  tx: Transaction,
  jobs: JobSender,
  adminId: string,
  { subject, subjectId, reportedUserId: userId }: ReportRow,
  decision: CaseDecision,
): Promise<{ noticeId: string | null; isAdminOut?: boolean }> {
  if (decision.decision === 'none') return { noticeId: null };
  const { reason, note } = decision;
  const words = { reason, note };
  switch (decision.decision) {
    case 'warn':
      return { noticeId: await sendNotice(tx, { adminId, userId, words, kind: 'warning' }) };
    case 'suspend': {
      const change = { userId, actorId: adminId, status: 'suspended', ...words } as const;
      const isAdminOut = await moderateUser(tx, jobs, change);
      return { noticeId: await findSuspension(tx, userId), isAdminOut };
    }
    case 'remove': {
      const isThere = subject !== 'item' || (await findListedItem(tx, subjectId)) !== undefined;
      if (!isRemovable(subject) || !isThere) {
        throw conflict('not_removable', 'Only an item that is still there, or a rating');
      }
      const remove = subject === 'item' ? removeItem : removeRating;
      return remove(tx, adminId, subjectId, words);
    }
  }
}

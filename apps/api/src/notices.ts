import {
  type Database,
  notices,
  offers,
  ratings,
  sales,
  tell,
  type Transaction,
  writeAudit,
} from '@app/db';
import { noticeAfter, type NoticeEvent, type NoticeKind, type ReportReason } from '@app/domain';
import { and, desc, eq, ne, type SQL, sql } from 'drizzle-orm';

import { conflict } from './aftercare.ts';
import { HttpError } from './errors.ts';
import { comesAfter, cutPage, microsecondsOf, type Page } from './pages.ts';

type Reader = Pick<Database, 'select'>;
export type NoticeRow = typeof notices.$inferSelect;

export const noSuchNotice = () => new HttpError(404, 'not_found', 'There is no such notice');

/** Of an item that is still down. There is one at most for each item. */
export const isRemovalNotice = and(
  eq(notices.kind, 'item_removed'),
  ne(notices.status, 'withdrawn'),
);

/** What an admin tells the person. Never that somebody has reported them. */
export interface Words {
  reason: ReportReason;
  note: string;
}
type About =
  | { kind: 'item_removed'; itemId: string; about: string }
  | { kind: 'rating_removed'; ratingId: string }
  | { kind: Exclude<NoticeKind, 'item_removed' | 'rating_removed'> };

/** Tells someone what an admin has done. The caller does it, in the same transaction and before this. */
export async function sendNotice(
  tx: Transaction,
  { adminId, userId, words, ...about }: { adminId: string; userId: string; words: Words } & About,
): Promise<string> {
  const { reason, note } = words;
  const [sent] = await tx
    .insert(notices)
    .values({ userId, madeBy: adminId, reason, note, ...about })
    .returning({ id: notices.id });
  if (sent === undefined) throw new Error('The notice was not saved');
  await writeAudit(tx, {
    actorId: adminId,
    action: 'notice.sent',
    entity: 'notice',
    entityId: sent.id,
    after: { userId, kind: about.kind, reason },
  });
  await tellAbout(tx, userId, sent.id);
  return sent.id;
}

/** Keeps a notice or takes it back. The caller holds it, and undoes what it was about. */
export async function endNotice(
  tx: Transaction,
  adminId: string,
  { id, status, userId }: Pick<NoticeRow, 'id' | 'status' | 'userId'>,
  event: Exclude<NoticeEvent, 'answered'>,
  decisionNote: string | null,
): Promise<void> {
  const after = noticeAfter(status, event);
  if (after === undefined) throw new Error(`A notice could not become ${event}`);
  await tx
    .update(notices)
    .set({ status: after, decidedBy: adminId, decidedAt: sql`now()`, decisionNote })
    .where(eq(notices.id, id));
  await writeAudit(tx, {
    actorId: adminId,
    action: `notice.${event}`,
    entity: 'notice',
    entityId: id,
    before: { status },
    after: { status: after },
  });
  await tellAbout(tx, userId, id);
}

/** An admin is on no side, so "by" stays empty. */
const tellAbout = (tx: Transaction, userId: string, id: string) =>
  tell(tx, { kind: 'notice', groupId: id, refId: id, by: null, to: 'person', userId });

/** A notice that nobody else can change before the transaction ends. */
export async function lockNotice(
  tx: Transaction,
  where: SQL | undefined,
): Promise<NoticeRow | undefined> {
  const [notice] = await tx.select().from(notices).where(where).for('update');
  return notice;
}

/** The one answer of the person. The same again changes nothing, whatever has happened since. */
export async function answerNotice(
  tx: Transaction,
  userId: string,
  noticeId: string,
  answer: string,
): Promise<void> {
  const isTheirs = and(eq(notices.id, noticeId), eq(notices.userId, userId));
  const notice = await lockNotice(tx, isTheirs);
  if (notice === undefined) throw noSuchNotice();
  if (notice.answer === answer) return;
  if (notice.status === 'withdrawn') {
    throw conflict('notice_over', 'We have taken this back. It needs no answer');
  }
  const status = noticeAfter(notice.status, 'answered');
  if (status === undefined) throw conflict('already_answered', 'You have answered this already');
  await tx
    .update(notices)
    .set({ status, answer, answeredAt: sql`now()` })
    .where(isTheirs);
  await writeAudit(tx, {
    actorId: userId,
    action: 'notice.answered',
    entity: 'notice',
    entityId: noticeId,
  });
}

/** What the person and an admin read of a notice. The person never learns which admin it was. */
export function viewNotice(notice: NoticeRow) {
  const { id, kind, reason, note, itemId, about, createdAt, status } = notice;
  const { answer, answeredAt, decidedAt, decisionNote } = notice;
  return {
    id,
    kind,
    reason,
    note,
    item: itemId === null || about === null ? null : { id: itemId, title: about },
    createdAt,
    canAnswer: noticeAfter(status, 'answered') !== undefined,
    answer: answer === null || answeredAt === null ? null : { text: answer, at: answeredAt },
    outcome:
      decidedAt === null ? null : { kept: status === 'kept', note: decisionNote, at: decidedAt },
  };
}

/** Notices as the person reads them: with the rating of theirs that one is about. */
async function readNotices(db: Reader, where: SQL | undefined, limit: number) {
  const { createdAt, id } = notices;
  const rows = await db
    .select({
      notice: notices,
      rating: { stars: ratings.stars, comment: ratings.comment },
      itemTitle: offers.itemTitle,
      microseconds: microsecondsOf(createdAt),
    })
    .from(notices)
    .leftJoin(ratings, eq(ratings.id, notices.ratingId))
    .leftJoin(sales, eq(sales.id, ratings.saleId))
    .leftJoin(offers, eq(offers.id, sales.offerId))
    .where(where)
    .orderBy(desc(createdAt), desc(id))
    .limit(limit);
  return rows.map(({ notice, rating, itemTitle, microseconds }) => ({
    ...viewNotice(notice),
    rating: rating === null || itemTitle === null ? null : { ...rating, itemTitle },
    microseconds,
  }));
}

/** The caller has checked whose it is. */
export async function loadNotice(db: Reader, noticeId: string) {
  const [notice] = await readNotices(db, eq(notices.id, noticeId), 1);
  if (notice === undefined) throw noSuchNotice();
  return notice;
}

/** What we have told this person, the newest first. */
export async function listNotices(db: Reader, userId: string, { after, limit }: Page) {
  const { createdAt, id } = notices;
  const where = and(eq(notices.userId, userId), comesAfter(createdAt, id, after));
  const { rows, next } = cutPage(await readNotices(db, where, limit + 1), limit, (row) => row);
  return { notices: rows, next };
}

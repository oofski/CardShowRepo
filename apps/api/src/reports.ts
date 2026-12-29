import { businessConfig } from '@app/config';
import {
  type Database,
  messages,
  ratings,
  reports,
  sellerAccounts,
  threads,
  type Transaction,
  USER_LOCK,
  users,
} from '@app/db';
import type { ReportSubject } from '@app/domain';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';

import { findByHandle, type LoadedAccount } from './accounts.ts';
import { conflict } from './aftercare.ts';
import { HttpError } from './errors.ts';
import { loadListing } from './listings.ts';
import { findPublicItem, isPartOfThread, noSuchListing } from './messages.ts';
import { findShownCard } from './public-collections.ts';
import { isVisible } from './ratings.ts';

type Reader = Pick<Database, 'select' | '$count'>;
type Account = Pick<LoadedAccount, 'id' | 'memberships' | 'collector'>;
type Report = typeof reports.$inferInsert;
type Subject = Pick<Report, 'subject' | 'subjectId' | 'reportedUserId' | 'listing'>;

/** What a report is about: exactly one of them. */
export interface Target {
  itemId?: string | undefined;
  messageId?: string | undefined;
  handle?: string | undefined;
  ratingId?: string | undefined;
}
export function subjectOf({ itemId, messageId, handle }: Target): ReportSubject {
  if (itemId !== undefined) return 'item';
  if (messageId !== undefined) return 'message';
  return handle === undefined ? 'rating' : 'person';
}

/** Saves a report. Someone who has an open one about the same thing gets that one back. */
export async function addReport(
  tx: Transaction,
  account: Account,
  { itemId, messageId, handle, ratingId }: Target,
  words: Pick<Report, 'reason' | 'note'>,
) {
  let about: Subject | undefined;
  if (itemId !== undefined) about = await aboutItem(tx, account, itemId);
  else if (messageId !== undefined) about = await aboutMessage(tx, account, messageId);
  else if (handle !== undefined) about = await aboutPerson(tx, account, handle);
  else if (ratingId !== undefined) about = await aboutRating(tx, account, ratingId);
  if (about === undefined) throw new Error('The report is about nothing');

  // All reports of one person wait for each other, so that they can be counted.
  await tx.select({ id: users.id }).from(users).where(eq(users.id, account.id)).for(USER_LOCK);

  const saved = { id: reports.id, createdAt: reports.createdAt };
  const [added] = await tx
    .insert(reports)
    .values({ reporterId: account.id, ...about, ...words })
    .onConflictDoNothing()
    .returning(saved);
  if (added !== undefined) {
    const isOpen = and(eq(reports.reporterId, account.id), isNull(reports.closedAt));
    if ((await tx.$count(reports, isOpen)) > businessConfig.moderation.openReportsPerPerson) {
      throw conflict('too_many_reports', 'We have not looked at your other reports yet');
    }
    return { report: added, isNew: true };
  }
  const [open] = await tx
    .select(saved)
    .from(reports)
    .where(
      and(
        eq(reports.reporterId, account.id),
        eq(reports.subject, about.subject),
        eq(reports.subjectId, about.subjectId),
        isNull(reports.closedAt),
      ),
    );
  if (open === undefined) throw new Error('The report was not saved');
  return { report: open, isNew: false };
}

/** With what everyone sees of it at this moment, because the seller can change or delete it. */
async function aboutItem(db: Reader, account: Account, itemId: string): Promise<Subject> {
  const item = await findPublicItem(db, itemId);
  if (item === undefined) return aboutShownCard(db, account, itemId);
  if (account.memberships.some(({ sellerId }) => sellerId === item.sellerId)) throw ownContent();
  const listing = await loadListing(db, itemId);
  return { subject: 'item', subjectId: item.id, reportedUserId: item.ownerId, listing };
}

/** One that is not for sale, and that everybody sees in a collection. */
async function aboutShownCard(db: Reader, account: Account, itemId: string): Promise<Subject> {
  const shown = await findShownCard(db, itemId);
  if (shown === undefined) throw noSuchListing();
  const { sellerId, ownerId, card } = shown;
  const worksThere = account.memberships.some((one) => one.sellerId === sellerId);
  if (ownerId === account.id || worksThere) throw ownContent();
  return { subject: 'item', subjectId: card.id, reportedUserId: ownerId, listing: card };
}

/** Only one that the other side wrote to them. */
async function aboutMessage(db: Reader, account: Account, messageId: string): Promise<Subject> {
  const [message] = await db
    .select({ id: messages.id, senderId: messages.senderId, buyerId: threads.buyerId })
    .from(messages)
    .innerJoin(threads, eq(threads.id, messages.threadId))
    .where(and(eq(messages.id, messageId), isPartOfThread(account)));
  const isFromBuyer = message?.senderId === message?.buyerId;
  const isBuyer = message?.buyerId === account.id;
  if (message === undefined || isFromBuyer === isBuyer) {
    throw new HttpError(404, 'not_found', 'There is no such message');
  }
  return { subject: 'message', subjectId: message.id, reportedUserId: message.senderId };
}

/** The same for someone who is suspended, so that nobody learns of it here. */
async function aboutPerson(db: Reader, account: Account, handle: string): Promise<Subject> {
  const { id, displayName } = await findByHandle(db, handle);
  const sellerIds = account.memberships.map(({ sellerId }) => sellerId);
  const worksFor = and(eq(sellerAccounts.ownerUserId, id), inArray(sellerAccounts.id, sellerIds));
  if (id === account.id || (await db.$count(sellerAccounts, worksFor)) > 0) throw ownContent();
  return {
    subject: 'person',
    subjectId: id,
    reportedUserId: id,
    listing: { handle, displayName }, // the name can change
  };
}

/** One that everyone can read, or that is about the reporter. */
async function aboutRating(db: Reader, account: Account, ratingId: string): Promise<Subject> {
  const isAboutThem = eq(ratings.rateeId, account.id);
  const isOnPage = and(eq(ratings.side, 'buyer'), eq(users.status, 'active'));
  const [rating] = await db
    .select({ raterId: ratings.raterId, stars: ratings.stars, comment: ratings.comment })
    .from(ratings)
    .innerJoin(users, eq(users.id, ratings.rateeId))
    .where(and(eq(ratings.id, ratingId), isVisible, or(isAboutThem, isOnPage)));
  if (rating === undefined) throw new HttpError(404, 'not_found', 'There is no such rating');
  const { raterId, ...seen } = rating;
  if (raterId === account.id) throw ownContent();
  return { subject: 'rating', subjectId: ratingId, reportedUserId: raterId, listing: seen };
}

const ownContent = () =>
  new HttpError(409, 'own_content', 'You cannot report yourself or your own seller');

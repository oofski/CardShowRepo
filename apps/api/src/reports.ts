import {
  type Database,
  messages,
  reports,
  sellerAccounts,
  threads,
  type Transaction,
} from '@app/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';

import { findByHandle, type LoadedAccount } from './accounts.ts';
import { HttpError } from './errors.ts';
import { loadListing } from './listings.ts';
import { findPublicItem, isPartOfThread, noSuchListing } from './messages.ts';

type Reader = Pick<Database, 'select' | '$count'>;
type Account = Pick<LoadedAccount, 'id' | 'memberships'>;
type Report = typeof reports.$inferInsert;
type Subject = Pick<Report, 'subject' | 'subjectId' | 'reportedUserId' | 'listing'>;

/** What a report is about: exactly one of the three. */
export interface Target {
  itemId?: string | undefined;
  messageId?: string | undefined;
  handle?: string | undefined;
}

/** Saves a report. Someone who has an open one about the same thing gets that one back. */
export async function addReport(
  tx: Transaction,
  account: Account,
  { itemId, messageId, handle }: Target,
  words: Pick<Report, 'reason' | 'note'>,
) {
  let about: Subject | undefined;
  if (itemId !== undefined) about = await aboutItem(tx, account, itemId);
  else if (messageId !== undefined) about = await aboutMessage(tx, account, messageId);
  else if (handle !== undefined) about = await aboutPerson(tx, account, handle);
  if (about === undefined) throw new Error('The report is about nothing');

  const saved = { id: reports.id, createdAt: reports.createdAt };
  const [added] = await tx
    .insert(reports)
    .values({ reporterId: account.id, ...about, ...words })
    .onConflictDoNothing()
    .returning(saved);
  if (added !== undefined) return { report: added, isNew: true };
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
  if (item === undefined) throw noSuchListing();
  if (account.memberships.some(({ sellerId }) => sellerId === item.sellerId)) throw ownContent();
  const listing = await loadListing(db, itemId);
  return { subject: 'item', subjectId: item.id, reportedUserId: item.ownerId, listing };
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
  const { id } = await findByHandle(db, handle);
  const sellerIds = account.memberships.map(({ sellerId }) => sellerId);
  const worksFor = and(eq(sellerAccounts.ownerUserId, id), inArray(sellerAccounts.id, sellerIds));
  if (id === account.id || (await db.$count(sellerAccounts, worksFor)) > 0) throw ownContent();
  return { subject: 'person', subjectId: id, reportedUserId: id };
}

const ownContent = () =>
  new HttpError(409, 'own_content', 'You cannot report yourself or your own seller');

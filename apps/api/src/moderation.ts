import { businessConfig } from '@app/config';
import {
  type Database,
  isInShownCollection,
  items,
  type JobSender,
  lockItem,
  lockItems,
  notices,
  ratings,
  sellerAccounts,
  type Transaction,
  users,
  writeAudit,
} from '@app/db';
import { noticeAfter, REPORT_REASONS } from '@app/domain';
import { and, eq, isNotNull, isNull, ne, or, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';

import { lockForAdmin, moderateUser } from './accounts.ts';
import { conflict } from './aftercare.ts';
import { closeUnfitOffers, describeItem } from './deals.ts';
import { HttpError } from './errors.ts';
import { publicSellerSchema, textSchema } from './fields.ts';
import { lockSeller, noSuchItem } from './items.ts';
import {
  endNotice,
  isRemovalNotice,
  lockNotice,
  noSuchNotice,
  sendNotice,
  type Words,
} from './notices.ts';
import { findShownCard } from './public-collections.ts';

type Reader = Pick<Database, 'select'>;

export const adminPersonSchema = publicSellerSchema
  .extend({ status: z.enum(['active', 'suspended']) })
  .meta({ id: 'AdminPerson' });
/** The columns for it. Never an email address or a phone number, also not for an admin. */
export const adminPerson = {
  handle: users.handle,
  displayName: users.displayName,
  status: users.status,
};
const noteSchema = textSchema(businessConfig.moderation.noteLength);
/** What an admin says when they do something to someone. */
export const wordsSchema = {
  reason: z.enum(REPORT_REASONS),
  note: noteSchema.describe(
    'The person reads it. Never write that somebody has reported them, or who. For a message, do not name ' +
      'the conversation',
  ),
};
/** What an admin says when they decide about an answer or put something back. */
export const outcomeNoteSchema = noteSchema.describe('The person reads it');

/** What an admin looks at or decides about, and whom it is about. */
export interface Case<Value = string> {
  subject: Value;
  id: Value;
  personId: Value;
}

/**
 * Whether an admin is a part of a case: who has reported it, whom it is about, everyone who works with them, the
 * two sides of the conversation or the sale, and who sells the other slab that our own check has found. What two people
 * agree on for a card of a collection makes no sale, so their offer counts (D57). It asks the tables and not the loaded
 * account, which has no membership for the staff of a suspended seller.
 */
export const isOwnCase = (adminId: string, { subject, id, personId }: Case<SQL | string>) =>
  sql<boolean>`(${personId} = ${adminId}
    or exists (select from app.seller_members mine join app.seller_members theirs using (seller_id)
      where mine.user_id = ${adminId} and theirs.user_id = ${personId})
    or exists (select from app.reports sent
      left join app.items other on other.id = (sent.listing ->> 'otherItemId')::uuid
      left join app.seller_members mine on mine.seller_id = other.seller_id and mine.user_id = ${adminId}
      where sent.subject = ${subject} and sent.subject_id = ${id}
        and (sent.reporter_id = ${adminId} or mine.user_id is not null))
    or exists (select from app.messages m join app.threads t on t.id = m.thread_id
      left join app.seller_members mine on mine.seller_id = t.seller_id and mine.user_id = ${adminId}
      where ${subject} = 'message' and m.id = ${id}
        and (t.buyer_id = ${adminId} or mine.user_id is not null))
    or exists (select from app.sales s
      where ${subject} = 'item' and s.item_id = ${id} and ${adminId} in (s.buyer_id, s.sold_by))
    or exists (select from app.offers o
      where ${subject} = 'item' and o.item_id = ${id} and o.in_collection and o.status = 'accepted'
        and ${adminId} in (o.buyer_id, o.seller_user_id))
    or exists (select from app.ratings r join app.sales s on s.id = r.sale_id
      left join app.seller_members mine on mine.seller_id = s.seller_id and mine.user_id = ${adminId}
      where ${subject} = 'rating' and r.id = ${id}
        and (${adminId} in (s.buyer_id, s.sold_by) or mine.user_id is not null)))`;

export const ownCase = () =>
  conflict('own_case', 'You are a part of this case. Another admin has to look at it');

/** Nobody looks at or decides about their own case (D34). */
export async function refuseOwnCase(db: Reader, adminId: string, about: Case): Promise<void> {
  const [admin] = await db
    .select({ isOwn: isOwnCase(adminId, about) })
    .from(users)
    .where(eq(users.id, adminId));
  if (admin === undefined || admin.isOwn) throw ownCase();
}

/**
 * An item that everyone could see at some time: it was for sale, or somebody shows it in their collection. Whoever has
 * reported one there, or has taken it down, has seen it too, also when its owner hides it afterwards. What was always
 * private, nobody learns of, also no admin.
 */
export async function findListedItem(db: Reader, itemId: string) {
  const [item] = await db
    .select({ id: items.id, sellerId: items.sellerId, personId: sellerAccounts.ownerUserId })
    .from(items)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
    .where(
      and(
        eq(items.id, itemId),
        or(
          isNotNull(items.firstListedAt),
          isInShownCollection(),
          sql`exists (select from app.reports r where r.subject = 'item' and r.subject_id = ${itemId})`,
          sql`exists (select from app.notices n where n.item_id = ${itemId})`,
        ),
      ),
    );
  return item;
}

export const noSuchRating = () => new HttpError(404, 'not_found', 'There is no such rating');

/** Whoever wrote it. */
export async function findRater(db: Reader, ratingId: string): Promise<string> {
  const [rating] = await db
    .select({ personId: ratings.raterId })
    .from(ratings)
    .where(eq(ratings.id, ratingId));
  if (rating === undefined) throw noSuchRating();
  return rating.personId;
}

/** noticeId: what the person was told, now or when it was taken down before. */
export interface Removal {
  noticeId: string | null;
  isNew: boolean;
}

const isRemovalOf = (itemId: string) => and(eq(notices.itemId, itemId), isRemovalNotice);

async function findNoticeId(db: Reader, where: SQL | undefined): Promise<string | null> {
  const [notice] = await db.select({ id: notices.id }).from(notices).where(where);
  return notice?.id ?? null;
}

/**
 * Takes an item down, in every state of its sale. A hold or a sale goes on, but the seller is not paid before an
 * admin has decided (see the clock of the worker).
 */
export async function removeItem(
  tx: Transaction,
  adminId: string,
  itemId: string,
  words: Words,
): Promise<Removal> {
  const found = await findListedItem(tx, itemId);
  if (found === undefined) throw noSuchItem();
  // Or the seller could publish another item with the same certificate at this moment.
  await lockSeller(tx, found.sellerId);
  // With other cards of theirs that have the same number: nobody sees those in their collection any more, see
  // isInShownCollection(), so an open offer for one of them ends too.
  const isTwin = sql`${items.inCollectionSince} is not null and (${items.grader}, ${items.certNumber}) =
    (select same.grader, same.cert_number from app.items same where same.id = ${itemId})`;
  const locked = await lockItems(
    tx,
    and(eq(items.sellerId, found.sellerId), or(eq(items.id, itemId), isTwin)),
  );
  const item = locked.find(({ id }) => id === itemId);
  if (item === undefined) throw noSuchItem();
  if (item.removedAt !== null) {
    return { noticeId: await findNoticeId(tx, isRemovalOf(itemId)), isNew: false };
  }
  const isInCollection = (await findShownCard(tx, itemId)) !== undefined;
  await tx
    .update(items)
    .set({ removedAt: sql`now()`, visibility: 'private', version: item.version + 1 })
    .where(eq(items.id, itemId));
  const itemIds = locked.map(({ id }) => id);
  const what = await describeItem(tx, itemId);
  if (what === undefined) throw new Error('An item that was public does not say what it is');
  await writeAudit(tx, {
    actorId: adminId,
    action: 'item.removed',
    entity: 'item',
    entityId: itemId,
    before: { visibility: item.visibility, ...(isInCollection && { inCollection: true }) },
    // What it was too, whatever its owner writes into it later: nobody can publish this slab again, and an admin
    // still sees what everyone saw.
    after: {
      visibility: 'private',
      reason: words.reason,
      cardId: item.cardId,
      sealedProductId: item.sealedProductId,
      grader: item.grader,
      certNumber: item.certNumber,
      grade: item.grade,
      serial: item.serial,
      description: what.description,
    },
  });
  const to = { adminId, userId: found.personId, words, about: what.title };
  const noticeId = await sendNotice(tx, { ...to, kind: 'item_removed', itemId });
  await closeUnfitOffers(tx, adminId, itemIds); // once the notice is there, because the rule for a collection reads it
  return { noticeId, isNew: true };
}

/**
 * It stays private: only the seller publishes an item (LIST-2). It is in their collection again, when they still have it
 * there. The caller holds it.
 */
async function putItemBack(tx: Transaction, adminId: string, itemId: string): Promise<void> {
  await tx
    .update(items)
    .set({ removedAt: null, version: sql`${items.version} + 1` })
    .where(eq(items.id, itemId));
  await writeAudit(tx, {
    actorId: adminId,
    action: 'item.put_back',
    entity: 'item',
    entityId: itemId,
  });
}

/** Takes down what someone has written about the other side of a sale. */
export async function removeRating(
  tx: Transaction,
  adminId: string,
  ratingId: string,
  words: Words,
): Promise<Removal> {
  const personId = await findRater(tx, ratingId);
  const removed = await tx
    .update(ratings)
    .set({ removedAt: sql`now()` })
    .where(and(eq(ratings.id, ratingId), isNull(ratings.removedAt)))
    .returning({ id: ratings.id });
  if (removed.length === 0) {
    const isAboutIt = and(eq(notices.ratingId, ratingId), ne(notices.status, 'withdrawn'));
    return { noticeId: await findNoticeId(tx, isAboutIt), isNew: false };
  }
  await writeAudit(tx, {
    actorId: adminId,
    action: 'rating.removed',
    entity: 'rating',
    entityId: ratingId,
    after: { reason: words.reason },
  });
  const to = { adminId, userId: personId, words };
  const noticeId = await sendNotice(tx, { ...to, kind: 'rating_removed', ratingId });
  return { noticeId, isNew: true };
}

async function putRatingBack(tx: Transaction, adminId: string, ratingId: string): Promise<void> {
  await tx.update(ratings).set({ removedAt: null }).where(eq(ratings.id, ratingId));
  await writeAudit(tx, {
    actorId: adminId,
    action: 'rating.put_back',
    entity: 'rating',
    entityId: ratingId,
  });
}

export interface NoticeDecision {
  decision: 'keep' | 'withdraw';
  note: string;
}

/** Keeps what was done, or takes it back. The same again by the same admin changes nothing. */
export async function decideNotice(
  tx: Transaction,
  jobs: JobSender,
  adminId: string,
  noticeId: string,
  { decision, note }: NoticeDecision,
): Promise<void> {
  const isThis = eq(notices.id, noticeId);
  const [about] = await tx.select().from(notices).where(isThis);
  if (about === undefined) throw noSuchNotice();
  // What it is about comes first, as when it was taken down: people and items are locked before notices.
  if (about.itemId !== null) await lockItem(tx, about.itemId);
  if (about.kind === 'suspended') await lockForAdmin(tx, adminId, about.userId);
  const notice = await lockNotice(tx, isThis);
  if (notice === undefined) throw noSuchNotice();
  const event = decision === 'keep' ? 'kept' : 'withdrawn';
  if (notice.status === event && notice.decidedBy === adminId) return;
  if (noticeAfter(notice.status, event) === undefined) {
    throw notice.status === 'sent'
      ? conflict('not_answered', 'The person has not answered yet, so there is nothing to decide')
      : conflict('already_decided', 'Another decision was first. Load it again');
  }
  const { userId } = notice;
  if (event === 'withdrawn' && notice.kind === 'suspended') {
    // It takes the notice back too, because an admin can also begin there.
    await moderateUser(tx, jobs, { userId, actorId: adminId, status: 'active', note });
    return;
  }
  if (event === 'withdrawn') {
    if (notice.itemId !== null) await putItemBack(tx, adminId, notice.itemId);
    if (notice.ratingId !== null) await putRatingBack(tx, adminId, notice.ratingId);
  }
  await endNotice(tx, adminId, notice, event, note);
}

/** Puts an item back that was taken down. */
export async function withdrawRemoval(
  tx: Transaction,
  jobs: JobSender,
  adminId: string,
  itemId: string,
  note: string,
): Promise<void> {
  const noticeId = await findNoticeId(tx, isRemovalOf(itemId));
  if (noticeId === null) throw conflict('not_removed', 'This item is not taken down');
  await decideNotice(tx, jobs, adminId, noticeId, { decision: 'withdraw', note });
}

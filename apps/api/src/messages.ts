import { randomUUID } from 'node:crypto';

import {
  type Database,
  items,
  messages,
  sellerAccounts,
  tell,
  threads,
  type Transaction,
  users,
} from '@app/db';
import { dealNews, type DealSide } from '@app/domain';
import { and, asc, desc, eq, gt, inArray, lt, ne, or, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { answersFor, type LoadedAccount } from './accounts.ts';
import { buyers, hasBlocked, isClosed, openThread, owners, refuseIfClosed } from './contacts.ts';
import { loadTitle } from './deals.ts';
import { HttpError } from './errors.ts';
import { idFor } from './ids.ts';

type Reader = Pick<Database, 'select'>;
type Account = Pick<LoadedAccount, 'id' | 'memberships' | 'collector'>;

const writers = alias(users, 'writer');

/** The conversations that someone may see: their own, and those of the sellers that they work for. */
export const isPartOfThread = (account: Account): SQL | undefined => {
  const sellerIds = answersFor(account).map((membership) => membership.sellerId);
  return or(eq(threads.buyerId, account.id), inArray(threads.sellerId, sellerIds));
};

/** A message, for a query with its conversation. The buyer must never get the writer. */
const messageColumns = {
  message: {
    id: messages.id,
    number: messages.number,
    body: messages.body,
    sentAt: messages.createdAt,
  },
  from: sql<DealSide>`case when ${messages.senderId} = ${threads.buyerId} then 'buyer' else 'seller' end`,
  writer: { handle: writers.handle, displayName: writers.displayName },
};

function viewMessage<Message, Writer>(
  { message, from, writer }: { message: Message; from: DealSide; writer: Writer },
  you: DealSide,
) {
  return { ...message, from, writtenBy: you === 'seller' && from === 'seller' ? writer : null };
}

/**
 * Conversations as this person sees them, the last message first. sides has the ids that the code needs
 * and no answer may have.
 */
export async function readThreads(
  db: Reader,
  account: Account,
  where: { which: SQL | undefined; itemId?: string | undefined },
  limit: number,
) {
  // Whoever is both, because they joined the staff later, stays the buyer in their own conversation.
  const isBuyer = eq(threads.buyerId, account.id);
  // Private, sold, deleted and closed must look the same to the buyer, also when they look for an item.
  const seesItem = sql<boolean>`(not ${isBuyer} or coalesce(
    app.is_listed(${items.visibility}, ${items.saleState}) and not ${isClosed}, false))`;
  const rows = await db
    .select({
      id: threads.id,
      sellerId: threads.sellerId,
      buyerId: threads.buyerId,
      ownerId: sellerAccounts.ownerUserId,
      itemId: threads.itemId,
      seesItem,
      about: threads.about,
      lastMessageAt: threads.lastMessageAt,
      buyer: { handle: buyers.handle, displayName: buyers.displayName },
      seller: { handle: owners.handle, displayName: owners.displayName },
      isClosed,
      isBlockedByBuyer: hasBlocked(buyers.id, owners.id),
      isBlockedBySeller: hasBlocked(owners.id, buyers.id),
      ...messageColumns,
    })
    .from(threads)
    .innerJoin(buyers, eq(buyers.id, threads.buyerId))
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, threads.sellerId))
    .innerJoin(owners, eq(owners.id, sellerAccounts.ownerUserId))
    .leftJoin(items, eq(items.id, threads.itemId))
    .leftJoin(
      messages,
      and(eq(messages.threadId, threads.id), eq(messages.number, threads.messageCount)),
    )
    .leftJoin(writers, eq(writers.id, messages.senderId))
    .where(
      and(
        where.which,
        where.itemId === undefined ? undefined : and(eq(threads.itemId, where.itemId), seesItem),
      ),
    )
    .orderBy(desc(threads.lastMessageAt), desc(threads.id))
    .limit(limit);
  return rows.map(({ message, from, writer, ...row }) => {
    const you: DealSide = row.buyerId === account.id ? 'buyer' : 'seller';
    return {
      sides: { id: row.id, sellerId: row.sellerId, buyerId: row.buyerId, ownerId: row.ownerId },
      lastMessageAt: row.lastMessageAt,
      view: {
        id: row.id,
        itemId: row.seesItem ? row.itemId : null,
        about: row.about,
        you,
        other: you === 'buyer' ? row.seller : row.buyer,
        canWrite: !row.isClosed,
        isBlockedByYou: you === 'buyer' ? row.isBlockedByBuyer : row.isBlockedBySeller,
        lastMessage: message && viewMessage({ message, from, writer }, you),
      },
    };
  });
}

/** One of someone else gives the same answer as one that does not exist, also to an admin. */
export async function loadThread(db: Reader, account: Account, threadId: string) {
  const which = and(eq(threads.id, threadId), isPartOfThread(account));
  const [thread] = await readThreads(db, account, { which }, 1);
  if (thread === undefined) {
    throw new HttpError(404, 'not_found', 'There is no such conversation');
  }
  return thread;
}

/** Where a page ended: the time of its last message in milliseconds, and the id of its conversation. */
export const THREAD_CURSOR = /^\d{13}_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** A page of conversations. One that only has an offer so far is missing, until someone writes. */
export async function listThreads(
  db: Reader,
  account: Account,
  {
    sellerId,
    itemId,
    after,
    limit,
  }: {
    /** undefined = those of the account as a buyer. */
    sellerId: string | undefined;
    itemId: string | undefined;
    /** Has to match THREAD_CURSOR. */
    after: string | undefined;
    limit: number;
  },
) {
  const [time, id] = after?.split('_') ?? [];
  const which = and(
    sellerId === undefined
      ? eq(threads.buyerId, account.id)
      : and(eq(threads.sellerId, sellerId), ne(threads.buyerId, account.id)),
    sql`${threads.messageCount} > 0`, // as in the indexes
    time === undefined
      ? undefined
      : sql`(${threads.lastMessageAt}, ${threads.id}) < (${new Date(Number(time)).toISOString()}::timestamptz, ${id}::uuid)`,
  );
  const found = await readThreads(db, account, { which, itemId }, limit + 1);
  const page = found.slice(0, limit);
  const last = found.length > limit ? page.at(-1) : undefined;
  return {
    threads: page.map(({ view }) => view),
    next: last?.lastMessageAt ? `${last.lastMessageAt.getTime()}_${last.view.id}` : null,
  };
}

const readMessages = (db: Reader, where: SQL | undefined) =>
  db
    .select(messageColumns)
    .from(messages)
    .innerJoin(threads, eq(threads.id, messages.threadId))
    .innerJoin(writers, eq(writers.id, messages.senderId))
    .where(where);

/** Messages of a conversation in their order: the last ones, those before a number, or those after one. */
export async function listMessages(
  db: Reader,
  { id, you }: { id: string; you: DealSide },
  {
    before,
    after,
    limit,
  }: { before: number | undefined; after: number | undefined; limit: number },
) {
  const found = await readMessages(
    db,
    and(
      eq(messages.threadId, id),
      before === undefined ? undefined : lt(messages.number, before),
      after === undefined ? undefined : gt(messages.number, after),
    ),
  )
    .orderBy(after === undefined ? desc(messages.number) : asc(messages.number))
    .limit(limit + 1);
  const page = found.slice(0, limit).map((row) => viewMessage(row, you));
  return {
    messages: after === undefined ? page.toReversed() : page,
    isMore: found.length > limit,
  };
}

export async function loadMessage(db: Reader, messageId: string, you: DealSide) {
  const [message] = await readMessages(db, eq(messages.id, messageId));
  if (message === undefined) throw new Error('The message was not saved');
  return viewMessage(message, you);
}

/** Whose an item is, as long as it is public. */
export async function findPublicItem(db: Reader, itemId: string) {
  const [item] = await db
    .select({
      id: items.id,
      visibility: items.visibility,
      sellerId: items.sellerId,
      ownerId: owners.id,
    })
    .from(items)
    .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
    .innerJoin(owners, eq(owners.id, sellerAccounts.ownerUserId))
    .where(
      and(
        eq(items.id, itemId),
        sql`app.is_listed(${items.visibility}, ${items.saleState})`,
        eq(owners.status, 'active'),
      ),
    );
  return item;
}

/** The answer for everything that is not public, as on the page of a listing. */
export const noSuchListing = () => new HttpError(404, 'not_found', 'There is no such listing');

interface Draft {
  body: string;
  /** Of the phone, so that a message that is sent twice is saved once. */
  clientId?: string | undefined;
}

/** A buyer writes about a public item, in the conversation that they have about it or in a new one. */
export async function writeAboutItem(
  tx: Transaction,
  account: Account,
  itemId: string,
  draft: Draft,
): Promise<{ threadId: string; messageId: string; isNew: boolean }> {
  const buyerId = account.id;
  const item = await findPublicItem(tx, itemId);
  if (item === undefined) throw noSuchListing();
  const { sellerId } = item;
  if (account.memberships.some((membership) => membership.sellerId === sellerId)) {
    throw new HttpError(409, 'own_item', 'This is your own item');
  }
  const [known] = await tx
    .select({ id: threads.id })
    .from(threads)
    .where(and(eq(threads.itemId, item.id), eq(threads.buyerId, buyerId)));
  const id = known?.id ?? (await startThread(tx, buyerId, item));
  return { threadId: id, ...(await writeMessage(tx, { id, buyerId, sellerId }, buyerId, draft)) };
}

async function startThread(
  tx: Transaction,
  buyerId: string,
  { id: itemId, sellerId }: { id: string; sellerId: string },
): Promise<string> {
  await refuseIfClosed(tx, buyerId, sellerId);
  // Whoever deletes the item waits for this, or was first. Without the lock it could go before the
  // conversation is saved, and that would fail.
  await tx.select({ id: items.id }).from(items).where(eq(items.id, itemId)).for('key share');
  if ((await findPublicItem(tx, itemId)) === undefined) throw noSuchListing();
  const about = await loadTitle(tx, itemId);
  if (about === undefined) throw new Error('A public item does not say what it is');
  return openThread(tx, { itemId, sellerId, buyerId, about });
}

/** Adds a message. The same one again changes nothing, also after the conversation was closed. */
export async function writeMessage(
  tx: Transaction,
  thread: { id: string; buyerId: string; sellerId: string },
  senderId: string,
  { body, clientId }: Draft,
): Promise<{ messageId: string; isNew: boolean }> {
  const id = clientId === undefined ? randomUUID() : idFor(`${thread.id}:${senderId}`, clientId);
  const isSent = async () =>
    clientId !== undefined && (await tx.$count(messages, eq(messages.id, id))) > 0;
  if (await isSent()) return { messageId: id, isNew: false };
  await refuseIfClosed(tx, thread.buyerId, thread.sellerId);
  // Everyone else who writes here waits until this is saved. So the same request at the same moment is
  // found below, and whoever asks for what came after 17 cannot miss an 18 that is saved later than 19.
  const isThread = eq(threads.id, thread.id);
  await tx.select({ id: threads.id }).from(threads).where(isThread).for('no key update');
  if (await isSent()) return { messageId: id, isNew: false };
  const [last] = await tx
    .update(threads)
    .set({
      messageCount: sql`${threads.messageCount} + 1`,
      // now() is when the transaction began, which can be in another order. Whole milliseconds, because a
      // page of the list ends at such a time, and a Date has no more.
      lastMessageAt: sql`date_trunc('milliseconds', clock_timestamp())`,
    })
    .where(isThread)
    .returning({ number: threads.messageCount, sentAt: threads.lastMessageAt });
  if (!last?.sentAt) throw new Error('The conversation is not there any more');
  await tx.insert(messages).values({
    id,
    threadId: thread.id,
    senderId,
    number: last.number,
    body,
    createdAt: last.sentAt,
  });
  const about = { kind: 'message_received', groupId: thread.id, refId: thread.id } as const;
  const reader = senderId === thread.buyerId ? 'seller' : 'buyer';
  await tell(tx, dealNews({ ...about, by: senderId }, [reader], thread));
  return { messageId: id, isNew: true };
}

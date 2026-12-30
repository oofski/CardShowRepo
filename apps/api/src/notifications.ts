import {
  bids,
  booths,
  type Database,
  items,
  notifications,
  offers,
  sales,
  sellerAccounts,
  shows,
  threads,
  users,
} from '@app/db';
import {
  NEWS,
  NEWS_KINDS,
  type NewsKind,
  newsSide,
  newsTarget,
  type NewsTarget,
} from '@app/domain';
import { and, desc, eq, inArray, isNull, ne, or, type SQL, sql } from 'drizzle-orm';

import { answersFor, type LoadedAccount } from './accounts.ts';
import { describeItems } from './deals.ts';
import { comesAfter, cutPage, microsecondsOf, type Page } from './pages.ts';

type Reader = Pick<Database, 'select'>;
type Account = Pick<LoadedAccount, 'id' | 'isAdmin' | 'memberships' | 'collector'>;

/**
 * Whoever has left a seller sees nothing about it any more, and neither do the staff of a suspended one. Who is on our
 * team, only those on it read, and as everything else there only after their second step.
 */
const isYours = (account: Account): SQL | undefined => {
  const sellerIds = answersFor(account).map(({ sellerId }) => sellerId);
  return and(
    eq(notifications.userId, account.id),
    or(isNull(notifications.sellerId), inArray(notifications.sellerId, sellerIds)),
    account.isAdmin ? undefined : ne(notifications.kind, 'team_joined'),
  );
};
const isUnread = isNull(notifications.readAt);

/** What version 1 of the API can name. An app that is installed knows no other kind, so a new one looks like its closest. */
const CLOSEST = { item_for_sale: 'item_cheaper', team_joined: 'notice' } as const;
const isNewer = (kind: NewsKind): kind is keyof typeof CLOSEST => kind in CLOSEST;
export const KINDS_OF_API = NEWS_KINDS.filter((kind) => !isNewer(kind));

/** A page of news, the last thing first. */
export async function listNews(
  db: Reader,
  account: Account,
  { unread, after, limit }: Page & { unread: boolean },
) {
  const { id, happenedAt } = notifications;
  const found = await db
    .select({ news: notifications, microseconds: microsecondsOf(happenedAt) })
    .from(notifications)
    .where(and(isYours(account), unread ? isUnread : undefined, comesAfter(happenedAt, id, after)))
    .orderBy(desc(happenedAt), desc(id))
    .limit(limit + 1);
  const { rows, next } = cutPage(found, limit, ({ news, microseconds }) => ({
    id: news.id,
    microseconds,
  }));
  const page = rows.map(({ news }) => ({ ...news, what: newsTarget(news.kind, news.count) }));
  const subjects = new Map<string, Subject>();
  for (const [what, some] of Map.groupBy(page, (news) => news.what)) {
    const refIds = some.map((news) => news.refId);
    for (const subject of await SUBJECTS[what](db, refIds)) {
      subjects.set(`${what} ${subject.id}`, subject);
    }
  }
  const names = await findNames(
    db,
    page.flatMap(({ kind, refId }) => (kind === 'team_joined' ? [refId] : [])),
  );
  return {
    notifications: page.map(({ id: newsId, what, kind, count, sellerId, refId, ...news }) => {
      const side = newsSide(kind, sellerId);
      const subject = kind === 'team_joined' ? undefined : subjects.get(`${what} ${refId}`);
      const name = names.get(refId);
      return {
        id: newsId,
        kind: isNewer(kind) ? CLOSEST[kind] : kind,
        text: name === undefined ? NEWS[kind].text(count, side) : `${name} is on your team now`,
        title: subject?.title ?? null,
        count,
        as: side,
        sellerId,
        opens: { what, id: subject?.opens ?? subject?.id ?? null },
        happenedAt: news.happenedAt,
        isRead: news.readAt !== null,
      };
    }),
    next,
  };
}

/** Of people, by their id. */
async function findNames(db: Reader, userIds: string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const { id, displayName } = users;
  const found = await db.select({ id, displayName }).from(users).where(inArray(id, userIds));
  return new Map(found.map((user) => [user.id, user.displayName]));
}

/** What news is about. One is missing when there is nothing to see any more, or a whole list opens. */
interface Subject {
  /** As the news has it. */
  id: string;
  /** What the app needs instead of the id. */
  opens?: string;
  title: string | null;
}
type FindSubjects = (db: Reader, refIds: string[]) => Promise<Subject[]>;
const aList: FindSubjects = async () => [];

/**
 * The titles follow the rules of the page that opens, and are not stored with the news. So a buyer reads what an
 * item was when they made their offer, and never what a private item is now (D24).
 */
const SUBJECTS: Record<NewsTarget, FindSubjects> = {
  offer: async (db, refIds) =>
    db
      .select({ id: offers.id, title: offers.itemTitle })
      .from(offers)
      .where(inArray(offers.id, refIds)),
  sale: async (db, refIds) =>
    db
      .select({ id: sales.id, title: offers.itemTitle })
      .from(sales)
      .innerJoin(offers, eq(offers.id, sales.offerId))
      .where(inArray(sales.id, refIds)),
  thread: async (db, refIds) =>
    db
      .select({ id: threads.id, title: threads.about })
      .from(threads)
      .where(inArray(threads.id, refIds)),
  /** Only while everyone can see it. */
  listing: async (db, refIds) => {
    const listed = await db
      .select({ id: items.id })
      .from(items)
      .innerJoin(sellerAccounts, eq(sellerAccounts.id, items.sellerId))
      .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
      .where(
        and(
          inArray(items.id, refIds),
          sql`app.is_listed(${items.visibility}, ${items.saleState})`,
          eq(users.status, 'active'),
        ),
      );
    const itemIds = listed.map(({ id }) => id);
    const titles = await describeItems(db, itemIds);
    return itemIds.map((id) => ({ id, title: titles.get(id)?.title ?? null }));
  },
  seller: async (db, refIds) =>
    db
      .select({ id: sellerAccounts.id, opens: users.handle, title: users.displayName })
      .from(sellerAccounts)
      .innerJoin(users, eq(users.id, sellerAccounts.ownerUserId))
      .where(and(inArray(sellerAccounts.id, refIds), eq(users.status, 'active'))),
  show: async (db, refIds) =>
    db.select({ id: shows.id, title: shows.name }).from(shows).where(inArray(shows.id, refIds)),
  booth: async (db, refIds) =>
    db
      .select({ id: booths.id, title: shows.name })
      .from(booths)
      .innerJoin(shows, eq(shows.id, booths.showId))
      .where(inArray(booths.id, refIds)),
  bids: async (db, refIds) =>
    db.select({ id: bids.id, title: bids.title }).from(bids).where(inArray(bids.id, refIds)),
  notice: async (_db, refIds) => refIds.map((id) => ({ id, title: null })),
  want_matches: aList,
  seller_bids: aList,
  // Without a name: the list asks the auth provider first whether the address is still theirs.
  invites: aList,
};

/** More are not counted, because an app asks for this again and again. */
const COUNT_UP_TO = 100;

export async function countNews(db: Reader, account: Account) {
  const found = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(isYours(account), isUnread))
    .limit(COUNT_UP_TO + 1);
  return { unread: Math.min(found.length, COUNT_UP_TO), isMore: found.length > COUNT_UP_TO };
}

/**
 * Conversations with messages that somebody has not read, the last one first, and how many of them. inShop: it is about
 * something that a shop sells, where they work. What is about a card of their own collection is not: an offer for
 * such a card has begun each of these conversations.
 */
export async function findUnread(
  db: Reader,
  account: Account,
  collectionId: string | undefined,
): Promise<{ threadId: string; count: number; inShop: boolean }[]> {
  const isShop = inArray(
    notifications.sellerId,
    account.memberships.map(({ sellerId }) => sellerId),
  );
  const isOfCollection =
    collectionId === undefined
      ? sql`false`
      : sql`(${eq(notifications.sellerId, collectionId)} and exists (
          select from ${offers} where ${offers.itemId} = ${threads.itemId}
            and ${offers.buyerId} = ${threads.buyerId} and ${offers.inCollection}))`;
  return db
    .select({
      threadId: notifications.refId,
      count: notifications.count,
      inShop: sql<boolean>`(${isShop} and not ${isOfCollection}) is true`,
    })
    .from(notifications)
    .innerJoin(threads, eq(threads.id, notifications.refId))
    .where(and(isYours(account), isUnread, eq(notifications.kind, 'message_received')))
    .orderBy(desc(notifications.happenedAt), desc(notifications.id));
}

export type ReadNews =
  | { seen: { id: string; count: number }[] }
  | { about: string }
  | { all: true };

/** Marks news as read. What has grown since the person saw it stays unread. */
export async function readNews(
  db: Pick<Database, 'select' | 'update'>,
  account: Account,
  what: ReadNews,
): Promise<void> {
  let which: SQL | undefined;
  if ('seen' in what) {
    const seen = what.seen.map(({ id, count }) =>
      and(eq(notifications.id, id), eq(notifications.count, count)),
    );
    which = or(sql`false`, ...seen);
  } else if ('about' in what) {
    // The last of several things is only one of them, and the others are never news again.
    const isOnly = and(eq(notifications.refId, what.about), eq(notifications.count, 1));
    which = or(eq(notifications.groupId, what.about), isOnly);
  }
  // It never waits: a row that someone is writing at this moment gets more, and stays unread too.
  const found = db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(isYours(account), isUnread, which))
    .for('update', { skipLocked: true });
  await db
    .update(notifications)
    .set({ readAt: sql`now()`, sendAt: null })
    .where(inArray(notifications.id, found));
}

import { randomUUID } from 'node:crypto';

import { businessConfig } from '@app/config';
import {
  createDatabase,
  listings,
  notifications,
  type QueueWorker,
  type Transaction,
  users,
  wantMatches,
  withTransaction,
} from '@app/db';
import { NEWS, newsSide } from '@app/domain';
import { type Notifier, ProviderRefusedError } from '@app/providers';
import { and, asc, eq, exists, inArray, isNull, lte, not, or, type SQL, sql } from 'drizzle-orm';
import type { Pool } from 'pg';

import type { NewsJobDependencies } from './worker.ts';

const { keepDays, sendWithinMinutes } = businessConfig.notifications;

/** news.send and news.clean. */
export async function registerNewsJobs(
  worker: QueueWorker,
  deps: NewsJobDependencies,
): Promise<void> {
  await worker.handle('news.send', (_payload, signal) => sendNews(deps, signal));
  await worker.schedule('news.send', '* * * * *');
  await worker.handle('news.clean', (_payload, signal) => cleanNews(deps.pool, signal));
  await worker.schedule('news.clean', '19 9 * * *'); // the night in the United States
}

const SENT_AT_ONCE = 500;

/**
 * Sends what is due to the phones of people. It is marked as sent before, so that nobody gets a message twice.
 * What gets lost in a crash is still in the list of the app. Without a notifier (Q41) it is only marked, or years
 * of news would go out on the day when there is one.
 */
export async function sendNews(deps: NewsJobDependencies, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    const due = await withTransaction(deps.pool, claimDue);
    if (due.length === 0) return;
    const newsIds = due.filter((row) => row.isFresh).map((row) => row.id);
    for (const message of await writeMessages(deps.pool, newsIds)) {
      for (const notifier of deps.notifiers) await send(deps, notifier, message);
    }
  }
}

/** Late news is not worth a message, for example when the worker was away for a night. */
async function claimDue(tx: Transaction): Promise<{ id: string; isFresh: boolean }[]> {
  const { id, sendAt, happenedAt } = notifications;
  const latest = sql`greatest(${sendAt}, ${happenedAt})`;
  const due = await tx
    .select({
      id,
      isFresh: sql<boolean>`${latest} > now() - make_interval(mins => ${sendWithinMinutes})`,
    })
    .from(notifications)
    .where(lte(sendAt, sql`now()`))
    .orderBy(asc(sendAt))
    .limit(SENT_AT_ONCE)
    .for('update', { skipLocked: true });
  await tx
    .update(notifications)
    .set({ sendAt: null, sentAt: sql`now()` })
    .where(
      inArray(
        id,
        due.map((row) => row.id),
      ),
    );
  return due;
}

interface Message {
  text: string;
  email: string | null;
  phone: string | null;
}

/** One for each person who may still read it. The addresses are those of this moment, and go nowhere else. */
async function writeMessages(pool: Pool, newsIds: string[]): Promise<Message[]> {
  const worksThere = sql`exists (
    select from app.seller_members member
    join app.seller_accounts account on account.id = member.seller_id
    join app.users owner on owner.id = account.owner_user_id and owner.status = 'active'
    where member.seller_id = ${notifications.sellerId} and member.user_id = ${notifications.userId})`;
  const rows = await createDatabase(pool)
    .select({ news: notifications, email: users.email, phone: users.phone })
    .from(notifications)
    .innerJoin(users, and(eq(users.id, notifications.userId), eq(users.status, 'active')))
    .where(
      and(
        inArray(notifications.id, newsIds),
        isNull(notifications.readAt),
        or(isNull(notifications.sellerId), worksThere),
      ),
    );
  return [...Map.groupBy(rows, ({ news }) => news.userId).values()].flatMap((ofPerson) => {
    const [first] = ofPerson;
    if (first === undefined) return [];
    const { news, email, phone } = first;
    const text =
      ofPerson.length === 1
        ? NEWS[news.kind].text(news.count, newsSide(news.kind, news.sellerId))
        : `There are ${ofPerson.length} new things in the app`;
    return { text, email, phone };
  });
}

/** Nobody tries again. Neither the address nor the text belongs in the report. */
async function send(
  { reportError }: NewsJobDependencies,
  { channel, send: sendIt }: Notifier,
  { text, email, phone }: Message,
): Promise<void> {
  // A phone gets its address for push from the app (M8).
  const to = { email, sms: phone, push: null }[channel];
  if (to === null) return;
  const message = { key: randomUUID(), to, text, path: '/news', validMinutes: sendWithinMinutes };
  try {
    await sendIt(message);
  } catch (error) {
    const code = error instanceof ProviderRefusedError ? error.code : 'unavailable';
    reportError(new ProviderRefusedError(channel, code), { queue: 'news.send' });
  }
}

const DELETED_AT_ONCE = 5_000;

/** Old news, and what someone was told about items that are gone since. Offers, sales and messages stay. */
export async function cleanNews(pool: Pool, signal: AbortSignal): Promise<void> {
  const db = createDatabase(pool);
  const isListed = exists(
    db
      .select({ one: sql`1` })
      .from(listings)
      .where(eq(listings.itemId, wantMatches.itemId)),
  );
  const before = sql`now() - make_interval(days => ${keepDays})`;
  const old = [
    [notifications, sql`${notifications.happenedAt} < ${before}`],
    [wantMatches, and(sql`${wantMatches.createdAt} < ${before}`, not(isListed))],
  ] as const;
  for (const [table, isOld] of old) {
    while (!signal.aborted && (await withTransaction(pool, (tx) => remove(tx, table, isOld))) > 0);
  }
}

async function remove(
  tx: Transaction,
  table: typeof notifications | typeof wantMatches,
  isOld: SQL | undefined,
): Promise<number> {
  const found = await tx
    .select({ id: table.id })
    .from(table)
    .where(isOld)
    .limit(DELETED_AT_ONCE)
    .for('update', { skipLocked: true });
  const ids = found.map(({ id }) => id);
  if (ids.length > 0) await tx.delete(table).where(inArray(table.id, ids));
  return ids.length;
}

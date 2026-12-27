import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

import { businessConfig } from '@app/config';
import {
  createDatabase,
  listings,
  notifications,
  pushDevices,
  type QueueWorker,
  type Transaction,
  users,
  wantMatches,
  withTransaction,
} from '@app/db';
import { NEWS, newsSide } from '@app/domain';
import { ProviderRefusedError, type PushNotifier, type TextNotifier } from '@app/providers';
import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNull,
  lt,
  lte,
  not,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import type { Pool } from 'pg';

import type { NewsJobDependencies } from './worker.ts';

const { keepDays, sendWithinMinutes } = businessConfig.notifications;

/** news.send, push.hello and news.clean. */
export async function registerNewsJobs(
  worker: QueueWorker,
  deps: NewsJobDependencies,
): Promise<void> {
  await worker.handle('news.send', (_payload, signal) => sendNews(deps, signal));
  await worker.schedule('news.send', '* * * * *');
  await worker.handle('push.hello', ({ deviceId }) => sayHello(deps, deviceId));
  await worker.handle('news.clean', (_payload, signal) => cleanNews(deps.pool, signal));
  await worker.schedule('news.clean', '19 9 * * *'); // the night in the United States
}

const CLAIMED_AT_ONCE = 500;
const SENT_AT_ONCE = 10;
const HELLO = 'This phone gets your news now';

/**
 * Sends what is due to the phones of people. It is marked as sent before, so that nobody gets a message twice.
 * What gets lost in a crash is still in the list of the app. Without a notifier it is only marked, or years of news
 * would go out on the day when there is one.
 */
export async function sendNews(deps: NewsJobDependencies, signal: AbortSignal): Promise<void> {
  const report = reportOnce(deps, 'news.send');
  while (!signal.aborted) {
    const due = await withTransaction(deps.pool, claimDue);
    if (due.length === 0) return;
    const newsIds = due.filter((row) => row.isFresh).map((row) => row.id);
    const messages = await writeMessages(deps.pool, newsIds);
    const steps = messages.flatMap((message) =>
      deps.notifiers.map((notifier) => async () => {
        if (notifier.channel === 'push') await sendToPhones(deps, notifier, message, report);
        else await sendText(notifier, message, report);
      }),
    );
    // Side by side, so that a slow service does not keep everybody else waiting.
    const left = steps.values();
    const sendRest = async () => {
      for (const step of left) {
        if (signal.aborted) return;
        await step();
      }
    };
    await Promise.all(Array.from({ length: SENT_AT_ONCE }, sendRest));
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
    .limit(CLAIMED_AT_ONCE)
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
  userId: string;
  text: string;
  /** One thing opens itself, and several open the list. */
  path: string;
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
  return [...Map.groupBy(rows, ({ news }) => news.userId)].flatMap(([userId, ofPerson]) => {
    const [first] = ofPerson;
    if (first === undefined) return [];
    const { news, email, phone } = first;
    if (ofPerson.length > 1) {
      const text = `There are ${ofPerson.length} new things in the app`;
      return { userId, text, path: '/news', email, phone };
    }
    const text = NEWS[news.kind].text(news.count, newsSide(news.kind, news.sellerId));
    return { userId, text, path: `/news?id=${news.id}`, email, phone };
  });
}

type Report = (channel: string, code: string) => void;

/** Neither the address nor the text belongs in it. In an outage one report is enough, and not one for each phone. */
function reportOnce({ reportError }: NewsJobDependencies, queue: string): Report {
  const reported = new Set<string>();
  return (channel, code) => {
    const problem = `${channel} ${code}`;
    if (reported.has(problem)) return;
    reported.add(problem);
    reportError(new ProviderRefusedError(channel, code), { queue });
  };
}

const codeOf = (error: unknown) =>
  error instanceof ProviderRefusedError ? error.code : 'unavailable';

/** Nobody tries again. */
async function sendText(
  { channel, send }: TextNotifier,
  { text, path, email, phone }: Message,
  report: Report,
): Promise<void> {
  const to = channel === 'email' ? email : phone;
  if (to === null) return;
  try {
    await send({ key: randomUUID(), to, text, path, validMinutes: sendWithinMinutes });
  } catch (error) {
    report(channel, codeOf(error));
  }
}

async function sendToPhones(
  deps: NewsJobDependencies,
  push: PushNotifier,
  message: Pick<Message, 'userId' | 'text' | 'path'>,
  report: Report,
): Promise<void> {
  const phones = await createDatabase(deps.pool)
    .select({ id: pushDevices.id })
    .from(pushDevices)
    .where(eq(pushDevices.userId, message.userId));
  for (const { id } of phones) await sendToPhone(deps, push, { ...message, deviceId: id }, report);
}

const AGAIN_AFTER_MS = 2_000;

/** Once more when there is no clear answer. A phone that got it the first time then shows it in the same place. */
async function sendToPhone(
  { pool }: NewsJobDependencies,
  push: PushNotifier,
  message: { userId: string; deviceId: string; text: string; path: string },
  report: Report,
): Promise<void> {
  const { userId, deviceId, text, path } = message;
  const db = createDatabase(pool);
  const same = { key: randomUUID(), text, path, validMinutes: sendWithinMinutes };
  for (let isLast = false; ; isLast = true) {
    // Read each time: they can have signed out meanwhile, and somebody else signed in.
    const [to] = await db
      .select()
      .from(pushDevices)
      .where(and(eq(pushDevices.id, deviceId), eq(pushDevices.userId, userId)));
    if (to === undefined) return;
    const problem = await push.send({ ...same, to }).then(() => undefined, codeOf);
    if (problem === undefined) return;
    if (problem === 'gone') {
      // Unless it has come back with new keys since.
      await db
        .delete(pushDevices)
        .where(and(eq(pushDevices.id, deviceId), eq(pushDevices.auth, to.auth)));
      return;
    }
    if (problem !== 'unavailable' || isLast) return report('push', problem);
    await setTimeout(AGAIN_AFTER_MS);
  }
}

async function sayHello(deps: NewsJobDependencies, deviceId: string): Promise<void> {
  const push = deps.notifiers.find((notifier) => notifier.channel === 'push');
  const [phone] = await createDatabase(deps.pool)
    .select({ userId: pushDevices.userId })
    .from(pushDevices)
    .innerJoin(users, and(eq(users.id, pushDevices.userId), eq(users.status, 'active')))
    .where(eq(pushDevices.id, deviceId));
  if (push === undefined || phone === undefined) return;
  const message = { userId: phone.userId, deviceId, text: HELLO, path: '/news' };
  await sendToPhone(deps, push, message, reportOnce(deps, 'push.hello'));
}

const DELETED_AT_ONCE = 5_000;

/**
 * Old news, what someone was told about items that are gone since, and phones where nobody has opened the app for as
 * long. Offers, sales and messages stay.
 */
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
    [pushDevices, lt(pushDevices.updatedAt, before)],
  ] as const;
  for (const [table, isOld] of old) {
    while (!signal.aborted && (await withTransaction(pool, (tx) => remove(tx, table, isOld))) > 0);
  }
}

async function remove(
  tx: Transaction,
  table: typeof notifications | typeof wantMatches | typeof pushDevices,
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

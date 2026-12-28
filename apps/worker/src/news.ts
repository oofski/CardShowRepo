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
  waitlist,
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
  // A phone that says nothing takes twelve seconds, and the next one should be greeted meanwhile.
  await worker.handle('push.hello', ({ deviceId }) => sayHello(deps, deviceId), 3);
  await worker.handle('news.clean', (_payload, signal) => cleanNews(deps.pool, signal));
  await worker.schedule('news.clean', '19 9 * * *'); // the night in the United States
}

const CLAIMED_AT_ONCE = 500;
const SENT_AT_ONCE = 10;
const HELLO = 'This phone gets your news now';

/**
 * Sends what is due to the phones of people. It is marked as sent before, so that nobody gets a message twice, and
 * what was not even tried goes back at the end. What gets lost in a crash is still in the list of the app. Without a
 * notifier it is only marked, or years of news would go out on the day when there is one.
 */
export async function sendNews(deps: NewsJobDependencies, signal: AbortSignal): Promise<void> {
  const run = startRun(deps, 'news.send');
  const untried: Due[] = [];
  while (!signal.aborted) {
    const due = await withTransaction(deps.pool, claimDue);
    if (due.length === 0) break;
    const newsIds = due.filter((row) => row.isFresh).map((row) => row.id);
    const messages = await writeMessages(deps.pool, newsIds);
    const left = new Set(await sendAll(deps, messages, run, signal));
    untried.push(...due.filter(({ id }) => left.has(id)));
  }
  await giveBack(deps.pool, untried);
}

interface Due {
  id: string;
  sendAt: Date | null;
  isFresh: boolean;
}

/** Late news is not worth a message, for example when the worker was away for a night. */
async function claimDue(tx: Transaction): Promise<Due[]> {
  const { id, sendAt, happenedAt } = notifications;
  const latest = sql`greatest(${sendAt}, ${happenedAt})`;
  const due = await tx
    .select({
      id,
      sendAt,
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

/**
 * With the time that it had, so that it gets too old as if nothing had happened. One by one, because whoever writes
 * news locks the same rows in another order.
 */
async function giveBack(pool: Pool, untried: Due[]): Promise<void> {
  const db = createDatabase(pool);
  for (const { id, sendAt } of untried) {
    await db
      .update(notifications)
      .set({ sendAt })
      .where(and(eq(notifications.id, id), isNull(notifications.readAt)));
  }
}

interface Message {
  newsIds: string[];
  userId: string;
  deviceIds: string[];
  text: string;
  /** One thing opens itself, and several open the list. */
  path: string;
  email: string | null;
  phone: string | null;
}

/**
 * One for each person who may still read it, the oldest news first. The addresses are those of this moment, and go
 * nowhere else.
 */
async function writeMessages(pool: Pool, newsIds: string[]): Promise<Message[]> {
  const db = createDatabase(pool);
  const worksThere = sql`exists (
    select from app.seller_members member
    join app.seller_accounts account on account.id = member.seller_id
    join app.users owner on owner.id = account.owner_user_id and owner.status = 'active'
    where member.seller_id = ${notifications.sellerId} and member.user_id = ${notifications.userId})`;
  const rows = await db
    .select({ news: notifications, email: users.email, phone: users.phone })
    .from(notifications)
    .innerJoin(users, and(eq(users.id, notifications.userId), eq(users.status, 'active')))
    .where(
      and(
        inArray(notifications.id, newsIds),
        isNull(notifications.readAt),
        or(isNull(notifications.sellerId), worksThere),
      ),
    )
    .orderBy(asc(notifications.happenedAt));
  const people = Map.groupBy(rows, ({ news }) => news.userId);
  const devices = await db
    .select({ id: pushDevices.id, userId: pushDevices.userId })
    .from(pushDevices)
    .where(inArray(pushDevices.userId, [...people.keys()]));
  const devicesOf = Map.groupBy(devices, ({ userId }) => userId);
  return [...people].flatMap(([userId, ofPerson]) => {
    const [first] = ofPerson;
    if (first === undefined) return [];
    const { news, email, phone } = first;
    const text =
      ofPerson.length === 1
        ? NEWS[news.kind].text(news.count, newsSide(news.kind, news.sellerId))
        : `There are ${ofPerson.length} new things in the app`;
    return {
      newsIds: ofPerson.map((row) => row.news.id),
      userId,
      deviceIds: (devicesOf.get(userId) ?? []).map(({ id }) => id),
      text,
      path: ofPerson.length === 1 ? `/news?id=${news.id}` : '/news',
      email,
      phone,
    };
  });
}

/** Returns the news that nobody has tried to send, because a service is away or the time is over. */
async function sendAll(
  deps: NewsJobDependencies,
  messages: Message[],
  run: Run,
  signal: AbortSignal,
): Promise<string[]> {
  const untried = new Set<Message>();
  const steps = messages.flatMap((message) => {
    const ways = deps.notifiers.flatMap((notifier) =>
      notifier.channel === 'push'
        ? message.deviceIds.map((id) => () => sendToPhone(deps, notifier, id, message, run))
        : () => sendText(notifier, message, run),
    );
    if (ways.length > 0) untried.add(message);
    return ways.map((send) => async () => {
      if (await send()) untried.delete(message);
    });
  });
  // Side by side, so that a phone or a service that says nothing does not keep everybody else waiting.
  const left = steps.values();
  const sendRest = async () => {
    for (const step of left) {
      if (signal.aborted) return;
      await step();
    }
  };
  await Promise.all(Array.from({ length: SENT_AT_ONCE }, sendRest));
  return [...untried].flatMap(({ newsIds }) => newsIds);
}

interface Run {
  /** Neither the address nor the text belongs in it. In an outage one is enough, and not one for each phone. */
  report: (channel: string, code: string) => void;
  /** The people whom a service has failed twice, since it last gave a clear answer to anybody. */
  failed: Map<string, Set<string>>;
}

function startRun({ reportError }: NewsJobDependencies, queue: string): Run {
  const reported = new Set<string>();
  return {
    report(channel, code) {
      const problem = `${channel} ${code}`;
      if (reported.has(problem)) return;
      reported.add(problem);
      reportError(new ProviderRefusedError(channel, code), { queue });
    },
    failed: new Map(),
  };
}

const codeOf = (error: unknown) =>
  error instanceof ProviderRefusedError ? error.code : 'unavailable';

/** Nobody tries again, so it always counts as tried. */
async function sendText(
  { channel, send }: TextNotifier,
  { text, path, email, phone }: Message,
  { report }: Run,
): Promise<boolean> {
  const to = channel === 'email' ? email : phone;
  if (to === null) return true;
  try {
    await send({ key: randomUUID(), to, text, path, validMinutes: sendWithinMinutes });
  } catch (error) {
    report(channel, codeOf(error));
  }
  return true;
}

const AGAIN_AFTER_MS = 2_000;
/** A service that has failed so many people is away until the next run. One person alone can have broken phones. */
const AWAY_AFTER_PEOPLE = 3;

/**
 * Once more when there is no clear answer. A phone that got it the first time then shows it in the same place.
 * Returns false when it did not even try, because the service is away.
 */
async function sendToPhone(
  { pool }: NewsJobDependencies,
  push: PushNotifier,
  deviceId: string,
  { userId, text, path }: Pick<Message, 'userId' | 'text' | 'path'>,
  { report, failed }: Run,
): Promise<boolean> {
  const db = createDatabase(pool);
  const same = { key: randomUUID(), text, path, validMinutes: sendWithinMinutes };
  for (let isLast = false; ; isLast = true) {
    // Read each time: they can have signed out meanwhile, and somebody else signed in.
    const [to] = await db
      .select()
      .from(pushDevices)
      .where(and(eq(pushDevices.id, deviceId), eq(pushDevices.userId, userId)));
    if (to === undefined) return true;
    const service = new URL(to.endpoint).host;
    if (!isLast && (failed.get(service)?.size ?? 0) >= AWAY_AFTER_PEOPLE) return false;
    const problem = await push.send({ ...same, to }).then(() => undefined, codeOf);
    if (problem === 'unavailable' && !isLast) {
      await setTimeout(AGAIN_AFTER_MS);
      continue;
    }
    if (problem === 'unavailable') {
      failed.set(service, (failed.get(service) ?? new Set()).add(userId));
    } else {
      failed.delete(service);
    }
    if (problem === 'gone') {
      // Unless it has come back with new keys since.
      await db
        .delete(pushDevices)
        .where(and(eq(pushDevices.id, deviceId), eq(pushDevices.auth, to.auth)));
    } else if (problem !== undefined) {
      report('push', problem);
    }
    return true;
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
  const message = { userId: phone.userId, text: HELLO, path: '/news' };
  await sendToPhone(deps, push, deviceId, message, startRun(deps, 'push.hello'));
}

const DELETED_AT_ONCE = 5_000;

/**
 * Old news, what someone was told about items that are gone since, and phones where nobody has opened the app for as
 * long. Offers, sales and messages stay. And emails on the waitlist, after the time that its page names.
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
    [
      waitlist,
      sql`${waitlist.createdAt} < now() - make_interval(days => ${businessConfig.waitlist.keepDays})`,
    ],
  ] as const;
  for (const [table, isOld] of old) {
    while (!signal.aborted && (await withTransaction(pool, (tx) => remove(tx, table, isOld))) > 0);
  }
}

async function remove(
  tx: Transaction,
  table: typeof notifications | typeof wantMatches | typeof pushDevices | typeof waitlist,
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

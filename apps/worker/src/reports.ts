import { businessConfig } from '@app/config';
import {
  createDatabase,
  type Database,
  isInShownCollection,
  notices,
  type QueueWorker,
  reports,
} from '@app/db';
import { eq, isNull, sql } from 'drizzle-orm';

import { ALARM_HOUR } from './provider-check.ts';
import type { NewsJobDependencies } from './worker.ts';

/** reports.find. */
export async function registerReportJobs(
  worker: QueueWorker,
  deps: NewsJobDependencies,
): Promise<void> {
  await worker.handle('reports.find', () => findReports(deps, new Date()));
  await worker.schedule('reports.find', '17 * * * *');
}

/**
 * Puts what looks like a fake or a copied photo into the list of reports (TRUST-4, Q24). An admin looks, and
 * nothing happens by itself. Each item is there once for each reason, for good: what an admin has found fine does
 * not come back. Once a day it also says how much waits for an admin, and each time when one admin did very much.
 */
export async function findReports(
  { pool, reportError }: Pick<NewsJobDependencies, 'pool' | 'reportError'>,
  now: Date,
): Promise<void> {
  const db = createDatabase(pool);
  await watchAdmins(db, reportError);
  if (now.getUTCHours() === ALARM_HOUR) await raiseAlarm(db, reportError);
  await findSameCerts(db);
  await findPhotosOfOthers(db);
}

/**
 * The slabs that everyone can see, some without a number: for sale, or in a collection. A private one is in no case, also
 * not as the other one.
 */
const shown = sql`shown as (
  select i.id, i.seller_id, i.grader, i.cert_number, i.first_listed_at, u.id as owner_id,
    app.is_listed(i.visibility, i.sale_state) as is_listed
  from app.items i
  join app.seller_accounts a on a.id = i.seller_id
  join app.users u on u.id = a.owner_user_id
  where (app.is_listed(i.visibility, i.sale_state) or ${isInShownCollection(sql`i`)})
    and i.grader is not null and u.status = 'active')`;

/**
 * Two sellers have the same slab. The case is about the one that was published later. Not when one of them only shows it
 * in a collection: people forget to take out what they have sold, and nobody can buy it there.
 */
async function findSameCerts(db: Database): Promise<void> {
  await db.execute(sql`with ${shown}
    insert into app.reports (subject, subject_id, reported_user_id, reason, listing)
    select distinct on (mine.id) 'item', mine.id, mine.owner_id, 'same_cert',
      jsonb_build_object('otherItemId', other.id)
    from shown mine
    join shown other using (grader, cert_number)
    where other.seller_id <> mine.seller_id and mine.is_listed and other.is_listed
      and (other.first_listed_at, other.id) < (mine.first_listed_at, mine.id)
    order by mine.id, other.first_listed_at, other.id
    on conflict do nothing`);
}

/**
 * A photo shows the number of a slab that someone else sells or shows: it is probably their photo. Pictures are not compared,
 * because two honest copies of one card look as alike as a copy of a photo.
 *
 * A bare number is stored as the code has it. The graders print some with zeros in front, and SGC without the hyphen
 * that we store, see cleanCertNumber(). So each number is tried in every form, one to a row: with a list in the join,
 * 100,000 listings took too long.
 */
async function findPhotosOfOthers(db: Database): Promise<void> {
  await db.execute(sql`with ${shown}, seen as (
      select mine.id, mine.seller_id, mine.owner_id, mine.cert_number, form,
        coalesce(found.grader, mine.grader) as grader
      from shown mine
      join app.item_photos p on p.item_id = mine.id and p.rendering > 0
      cross join lateral jsonb_to_recordset(p.checks -> 'numbers') as found (grader text, number text)
      cross join lateral ltrim(found.number, '0') as short
      cross join lateral unnest(array[found.number, short,
        lpad(short, greatest(length(short), 8), '0'),
        lpad(found.number, greatest(length(found.number), 10), '0'),
        regexp_replace(found.number, '^(\\d{7})(\\d{3})$', '\\1-\\2')]) as form)
    insert into app.reports (subject, subject_id, reported_user_id, reason, listing)
    select distinct on (mine.id) 'item', mine.id, mine.owner_id, 'photo_of_other',
      jsonb_build_object('otherItemId', other.id)
    from seen mine
    join shown other on other.grader = mine.grader and other.cert_number = mine.form
    where other.seller_id <> mine.seller_id and other.cert_number is distinct from mine.cert_number
    order by mine.id, other.first_listed_at, other.id
    on conflict do nothing`);
}

/** Only numbers: the rest is private, and an error report leaves the app. Disputes are in the MoneyAlarm. */
async function raiseAlarm(
  db: Database,
  reportError: NewsJobDependencies['reportError'],
): Promise<void> {
  const hoursSince = (column: typeof reports.createdAt | typeof notices.answeredAt) =>
    sql<number>`coalesce(floor(extract(epoch from now() - min(${column})) / 3600), 0)::int`;
  const [reported] = await db
    .select({
      count: sql<number>`count(distinct (${reports.subject}, ${reports.subjectId}))::int`,
      hours: hoursSince(reports.createdAt),
    })
    .from(reports)
    .where(isNull(reports.closedAt));
  const [answered] = await db
    .select({ count: sql<number>`count(*)::int`, hours: hoursSince(notices.answeredAt) })
    .from(notices)
    .where(eq(notices.status, 'answered'));
  const counts = {
    reports: reported?.count ?? 0,
    answers: answered?.count ?? 0,
    oldestHours: Math.max(reported?.hours ?? 0, answered?.hours ?? 0),
  };
  if (counts.reports + counts.answers === 0) return;
  const code = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([what, count]) => `${what}.${count}`)
    .join('-');
  reportError(adminAlarm('Reports wait for an admin', code), { queue: 'reports.find' });
}

/** An error report leaves out the message (D5). Its code stays. */
const adminAlarm = (message: string, code: string) =>
  Object.assign(new Error(message), { name: 'AdminAlarm', code });

/**
 * One admin did more in an hour than a person who reads does: perhaps somebody else has the account. What they do as
 * a seller or a buyer does not count, and neither does looking.
 *
 * Suspending one person writes many rows, but it is one action: all rows of a transaction have the same updated_at and
 * the same xmin. The time alone is not enough, because two requests can begin in the same microsecond.
 * Each action looks back for an hour, because the full hour of this job can cut an attack into two harmless halves.
 */
async function watchAdmins(
  db: Database,
  reportError: NewsJobDependencies['reportError'],
): Promise<void> {
  const { rows } = await db.execute<{ adminActions: number; suspensions: number }>(sql`
    with actions as (
      select l.actor_id, l.updated_at as done_at,
        bool_or(l.action = 'user.status_changed' and l.after ->> 'status' = 'suspended') as is_suspension
      from app.audit_log l
      join app.users admin on admin.id = l.actor_id and admin.is_admin
      where l.created_at > now() - interval '2 hours'
        and (l.entity in ('user', 'notice', 'report', 'rating', 'card', 'dispute', 'show', 'waitlist', 'change')
          or l.action in ('item.removed', 'item.put_back', 'seller.plan_granted'))
        and l.action not in ('report.read', 'dispute.read')
      group by l.actor_id, l.updated_at, l.xmin::text
    ), counted as (
      select actor_id, done_at, count(*) over hour_before as actions,
        count(*) filter (where is_suspension) over hour_before as suspensions
      from actions
      window hour_before as (partition by actor_id order by done_at
        range between interval '1 hour' preceding and current row)
    )
    select max(actions)::int as "adminActions", max(suspensions)::int as suspensions
    from counted where done_at > now() - interval '1 hour' group by actor_id`);
  const { adminActionsPerHour, suspensionsPerHour } = businessConfig.moderation;
  for (const { adminActions, suspensions } of rows) {
    const codes = [
      ...(adminActions > adminActionsPerHour ? [`adminActions.${adminActions}`] : []),
      ...(suspensions > suspensionsPerHour ? [`suspensions.${suspensions}`] : []),
    ];
    for (const code of codes) {
      reportError(adminAlarm('One admin did very much', code), { queue: 'reports.find' });
    }
  }
}

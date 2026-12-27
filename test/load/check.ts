import { createDatabase, items, offeredItems, wantMatches } from '@app/db';
import { findWrongListings, sendTestJob, type TestDatabase } from '@app/db/testing';
import { isSamePlayer } from '@app/domain';
import type { FakePayments } from '@app/providers/testing';
import { sql } from 'drizzle-orm';
import type { Pool } from 'pg';

import { waitUntil } from './database.ts';
import type { createPeople } from './people.ts';
import { RULES } from './rules.ts';

/** Rows that somebody else makes are not in the answers that people got. */
const MADE_FOR: Record<string, string> = { offers: 'and bid_id is null' };

/**
 * How often somebody looks for a card that came after `since`, and was not told. A job that was never sent leaves no
 * other trace. It does not count while a job still has the card, such as the one of a worker that died.
 */
export async function countUntold(pool: Pool, since: string): Promise<number> {
  const db = createDatabase(pool);
  const offered = offeredItems(db, sql`${items.createdAt} >= ${since}`);
  const untold = await db
    .select()
    .from(offered)
    .where(
      sql`not exists (select from ${wantMatches} told
          where told.want_id = ${offered.wantId} and told.item_id = ${offered.itemId})
        and not exists (select from pgboss.job where name = 'listings.changed'
          and state in ('created', 'retry', 'active') and data -> 'itemIds' ? ${offered.itemId}::text)`,
    );
  return untold.filter((row) => isSamePlayer(row, { player: row.wantedPlayer })).length;
}

/** What is wrong after a run: something that is lost or there twice, a rule that is broken, or work that nobody does. */
export async function findMistakes({
  db,
  database,
  stripe,
  deliverAll,
  people: { acts, saved, online },
  worked,
  since,
  abandoned,
}: {
  db: Pool;
  database: TestDatabase;
  stripe: FakePayments;
  /** Gives how many events there were. */
  deliverAll: () => Promise<number>;
  people: Awaited<ReturnType<typeof createPeople>>;
  /** What somebody could do to the end. */
  worked: ReadonlySet<string>;
  /** When the first of them came. */
  since: string;
  /** Jobs that wait until their time is over, because their worker is dead. */
  abandoned: readonly string[];
}): Promise<string[]> {
  const mistakes: string[] = [];
  const list = async <T extends object>(query: string, values: unknown[] = []) =>
    (await db.query<T>(query, values)).rows;

  // It only proves something when people could really do each of these.
  for (const name of Object.keys(acts)) {
    if (!worked.has(name)) mistakes.push(`Nobody ${name}, not even once`);
  }
  const settle = () =>
    waitUntil(
      'all jobs are done',
      async () => {
        if ((await deliverAll()) > 0) return false;
        const left = await list(
          `select from pgboss.job where state in ('created', 'retry', 'active') and start_after <= now()
           and id <> all($1::uuid[])`,
          [abandoned],
        );
        return left.length === 0;
      },
      60,
    );
  try {
    await settle();
    // Otherwise the sellers hear of new bids up to five minutes after the hour.
    await sendTestJob(database, 'bids.tell', {});
    await settle();
  } catch (error) {
    mistakes.push(String(error));
  }

  for (const [table, ids] of Object.entries(saved)) {
    const [found] = await list<{ all: number; known: number }>(
      `select count(*)::int as all, (count(*) filter (where id = any($2::uuid[])))::int as known
       from app.${table} where created_at >= $1 ${MADE_FOR[table] ?? ''}`,
      [since, [...ids]],
    );
    if (found?.known !== ids.size || found.all !== ids.size) {
      mistakes.push(
        `${table}: ${ids.size} were confirmed, ${found?.known} of them are there, ${found?.all} in all`,
      );
    }
  }

  const waiting = await list<{ id: string }>(
    `select data ->> 'saleId' as id from pgboss.job where id = any($1::uuid[])`,
    [abandoned],
  );
  const mustBePaid = online.filter((saleId) => !waiting.some(({ id }) => id === saleId));
  const unpaid = await list(
    `select id from app.sales where id = any($1::uuid[]) and payment_state <> 'paid'`,
    [mustBePaid],
  );
  if (unpaid.length > 0) mistakes.push(`${unpaid.length} sales were not paid`);
  const charged = Map.groupBy(stripe.payments(), ({ saleId }) => saleId);
  for (const payments of charged.values()) {
    if (payments.length > 1) mistakes.push('A sale was charged twice');
  }

  for (const [rule, query] of Object.entries(RULES)) {
    const broken = await list(query);
    if (broken.length > 0) mistakes.push(`Broken ${broken.length} times: ${rule}`);
  }
  const untold = await countUntold(db, since);
  if (untold > 0) mistakes.push(`${untold} times nobody was told of a card that they look for`);
  const wrong = await findWrongListings(database);
  if (wrong.length > 0) mistakes.push(`${wrong.length} listings are wrong`);
  return mistakes;
}

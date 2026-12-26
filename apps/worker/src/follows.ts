import {
  follows,
  listings,
  mayHearOf,
  type QueueWorker,
  tell,
  type Transaction,
  withTransaction,
} from '@app/db';
import { and, asc, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Pool } from 'pg';

import type { NewsJobDependencies } from './worker.ts';

/** follows.tell. */
export async function registerFollowJobs(
  worker: QueueWorker,
  { pool }: NewsJobDependencies,
): Promise<void> {
  await worker.handle('follows.tell', (_payload, signal) => tellFollowers(pool, signal));
  await worker.schedule('follows.tell', '41 * * * *');
}

const FOLLOWS_AT_ONCE = 1_000;
/**
 * A listing has the time when its transaction began, and nobody sees it before the end. So the last minutes wait
 * for the next run.
 */
const until = sql<Date>`now() - interval '5 minutes'`;
/** A worker that was away for longer tells no old news. */
const isRecent = and(
  gt(listings.listedAt, sql`now() - interval '2 days'`),
  lte(listings.listedAt, until),
);
/** With another name, because "for update of" takes none with a schema. */
const followed = alias(follows, 'followed');

/**
 * Tells followers how many new cards a seller has. Once an hour and not when they are published, because a seller
 * can list one card after the other.
 */
export async function tellFollowers(pool: Pool, signal: AbortSignal): Promise<void> {
  while (!signal.aborted && (await withTransaction(pool, tellSome)) > 0);
}

/** 0 = nothing is left. */
async function tellSome(tx: Transaction): Promise<number> {
  // The few sellers with something new come first. Asking for each follow took minutes with a big seller.
  const newest = tx
    .select({
      sellerId: listings.sellerId,
      listedAt: sql<Date>`max(${listings.listedAt})`.as('newest_at'),
    })
    .from(listings)
    .where(isRecent)
    .groupBy(listings.sellerId)
    .as('newest');
  const found = await tx
    .select({ id: followed.id })
    .from(followed)
    .innerJoin(newest, eq(newest.sellerId, followed.sellerId))
    .where(gt(newest.listedAt, followed.toldUntil))
    .orderBy(asc(followed.id))
    .limit(FOLLOWS_AT_ONCE)
    .for('update', { of: followed, skipLocked: true }); // whoever stops following now does not wait
  if (found.length === 0) return 0;
  const isLocked = inArray(
    follows.id,
    found.map(({ id }) => id),
  );
  // Counted once nobody else can tell them.
  const some = await tx
    .select({
      userId: follows.userId,
      sellerId: listings.sellerId,
      count: sql<number>`count(*)::int`,
    })
    .from(follows)
    .innerJoin(listings, eq(listings.sellerId, follows.sellerId))
    .where(
      and(
        isLocked,
        isRecent,
        gt(listings.listedAt, follows.toldUntil),
        mayHearOf(follows.userId, follows.sellerId),
      ),
    )
    .groupBy(follows.id, listings.sellerId);
  // Also for those who may not hear of it. It is no news for them later.
  await tx.update(follows).set({ toldUntil: until }).where(isLocked);
  await tell(
    tx,
    some.map(({ userId, sellerId, count }) => {
      const about = { kind: 'seller_listed', groupId: sellerId, refId: sellerId } as const;
      return { ...about, count, by: null, to: 'person', userId } as const;
    }),
  );
  return found.length;
}

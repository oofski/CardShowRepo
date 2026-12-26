import { businessConfig } from '@app/config';
import { addressNews, type News, NEWS, NEWS_KINDS, type NewsKind, type NewsRow } from '@app/domain';
import { inArray, sql } from 'drizzle-orm';

import type { Transaction } from './pool.ts';
import { notifications, sellerMembers } from './schema/index.ts';

const { againAfterMinutes, alertsAgainAfterMinutes } = businessConfig.notifications;
/** Postgres takes 65,535 values in one statement. */
const ROWS_PER_STATEMENT = 1_000;

/**
 * Writes down what someone should know. Call it in the transaction of what has happened, at its end: then there
 * is news exactly when the change is saved, and a job that runs again finds nothing to change and tells nobody
 * twice. What is unread, of one kind and about one thing, is one row whose count goes up.
 *
 * Only this function writes news. The rows are the last lock of every transaction, always in one order.
 */
export async function tell(tx: Transaction, news: News | readonly News[]): Promise<void> {
  const all = [news].flat() as readonly News[]; // the type of flat() loses that it can be readonly
  if (all.length === 0) return;
  const sellerIds = all.flatMap((one) => (one.to === 'person' ? [] : one.sellerId));
  const rows = addressNews(all, await membersOf(tx, [...new Set(sellerIds)]));
  for (const kind of NEWS_KINDS.toSorted()) {
    const ofKind = rows.filter((row) => row.kind === kind);
    for (let start = 0; start < ofKind.length; start += ROWS_PER_STATEMENT) {
      await write(tx, kind, ofKind.slice(start, start + ROWS_PER_STATEMENT));
    }
  }
}

async function write(tx: Transaction, kind: NewsKind, rows: NewsRow[]): Promise<void> {
  const { outside } = NEWS[kind];
  const again = outside === 'alert' ? alertsAgainAfterMinutes : againAfterMinutes;
  const { count, sellerId, sendAt, sentAt } = notifications;
  await tx
    .insert(notifications)
    .values(rows.map((row) => ({ ...row, sendAt: outside === 'never' ? null : sql`now()` })))
    .onConflictDoUpdate({
      target: [notifications.userId, notifications.kind, notifications.groupId],
      targetWhere: sql`read_at is null`,
      set: {
        // Someone who has left the seller, or works there now, is on another side of the same item. Then the row
        // becomes the news of that side, or whoever may not read about the old one would miss it.
        sellerId: sql`excluded.seller_id`,
        count: sql`excluded.count + case
          when ${sellerId} is not distinct from excluded.seller_id then ${count} else 0 end`,
        refId: sql`excluded.ref_id`,
        happenedAt: sql`clock_timestamp()`,
        updatedAt: sql`now()`,
        // The time of the first one stays. After it was sent, the next one waits a little.
        ...(outside !== 'never' && {
          sendAt: sql`coalesce(${sendAt}, greatest(now(), ${sentAt} + make_interval(mins => ${again})))`,
        }),
      },
    });
}

async function membersOf(tx: Transaction, sellerIds: string[]) {
  if (sellerIds.length === 0) return new Map<string, never[]>();
  const { sellerId, userId, role } = sellerMembers;
  const rows = await tx
    .select({ sellerId, userId, role })
    .from(sellerMembers)
    .where(inArray(sellerId, sellerIds));
  return Map.groupBy(rows, (row) => row.sellerId);
}

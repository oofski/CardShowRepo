import { cards, type Database, disputes, notices, reports } from '@app/db';
import { and, eq, isNull, min, sql } from 'drizzle-orm';
import { z } from 'zod';

import { countSellersInNeed } from './admin-sellers.ts';
import { FROM_SELLER } from './catalog.ts';

const waitingSchema = z.object({
  count: z.int(),
  oldestAt: z.date().nullable().describe('null = nothing waits, or nobody knows since when'),
});
export const overviewSchema = z.object({
  waiting: z.object({
    reports: waitingSchema.describe('Reported things, as in GET /admin/reports'),
    answers: waitingSchema.describe('Answers to our notices, as in GET /admin/notices'),
    disputes: waitingSchema.describe('As in GET /admin/disputes'),
    sellers: waitingSchema.describe('As in GET /admin/sellers?show=needs_us'),
  }),
  total: z.int().describe('All four together: the number to show'),
  typedCards: z
    .int()
    .describe(
      'Cards that a seller typed in and nobody has checked. Not in total, because it is never urgent',
    ),
});

/** What waits for a person, for the first page of an admin. */
export async function loadOverview(
  db: Pick<Database, 'select' | '$count'>,
): Promise<z.input<typeof overviewSchema>> {
  const [reported] = await db
    .select({
      count: sql<number>`count(distinct (${reports.subject}, ${reports.subjectId}))::int`,
      oldestAt: min(reports.createdAt),
    })
    .from(reports)
    .where(isNull(reports.closedAt));
  const [answered] = await db
    .select({ count: sql<number>`count(*)::int`, oldestAt: min(notices.answeredAt) })
    .from(notices)
    .where(eq(notices.status, 'answered'));
  const [disputed] = await db
    .select({ count: sql<number>`count(*)::int`, oldestAt: min(disputes.createdAt) })
    .from(disputes)
    .where(eq(disputes.status, 'admin'));
  const none = { count: 0, oldestAt: null };
  const waiting = {
    reports: reported ?? none,
    answers: answered ?? none,
    disputes: disputed ?? none,
    sellers: { count: await countSellersInNeed(db), oldestAt: null },
  };
  return {
    waiting,
    total: Object.values(waiting).reduce((sum, { count }) => sum + count, 0),
    typedCards: await db.$count(cards, and(isNull(cards.sellerId), eq(cards.source, FROM_SELLER))),
  };
}

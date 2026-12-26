import { businessConfig } from '@app/config';
import {
  createDatabase,
  type Database,
  disputes,
  hasNoJob,
  items,
  type LockedSale,
  lockSale,
  moveSale,
  type QueueWorker,
  sales,
  shipments,
  tell,
  type Transaction,
  users,
  withTransaction,
  writeAudit,
} from '@app/db';
import {
  DEAL_SIDES,
  dealNews,
  disputeAfter,
  type DisputeEvent,
  type SaleChange,
} from '@app/domain';
import { and, asc, eq, isNull, lte, sql } from 'drizzle-orm';

import type { MoneyJobDependencies } from './worker.ts';

const { windows } = businessConfig;
type ClockDependencies = Pick<MoneyJobDependencies, 'pool' | 'jobs' | 'reportError'>;
type Dispute = typeof disputes.$inferSelect;

/** sales.advance. */
export async function registerSaleClock(
  worker: QueueWorker,
  deps: MoneyJobDependencies,
): Promise<void> {
  await worker.handle('sales.advance', (_payload, signal) => advanceSales(deps, signal));
  await worker.schedule('sales.advance', '* * * * *');
}

const isDue = lte(sales.dueAt, sql`now()`);

/**
 * Ends what sales have waited for too long. Each in a transaction of its own, so one that fails does not stop
 * the others. When this runs late, people only get more time.
 */
export async function advanceSales(deps: ClockDependencies, signal: AbortSignal): Promise<void> {
  // All of them: with a limit, some that fail again and again would keep the others waiting for good.
  const due = await createDatabase(deps.pool)
    .select({ id: sales.id })
    .from(sales)
    .where(isDue)
    .orderBy(asc(sales.dueAt), asc(sales.id));
  for (const { id } of due) {
    if (signal.aborted) return;
    try {
      await withTransaction(deps.pool, (tx) => advance(tx, deps, id));
    } catch (error) {
      deps.reportError(error, { queue: 'sales.advance' });
    }
  }
}

async function advance(tx: Transaction, deps: ClockDependencies, saleId: string): Promise<void> {
  // Someone who holds the item is changing it at this moment. The next run looks again.
  const [free] = await tx
    .select({ id: items.id })
    .from(items)
    .where(sql`${items.id} = (select item_id from app.sales where id = ${saleId})`)
    .for('update', { skipLocked: true });
  if (free === undefined) return;
  const locked = await lockSale(tx, saleId);
  const isStillDue = (await tx.$count(sales, and(eq(sales.id, saleId), isDue))) > 0;
  if (locked === undefined || !isStillDue) return;

  const move = async (change: SaleChange, dueInMinutes?: number) => {
    const moved = await moveSale(tx, deps.jobs, {
      ...locked,
      change,
      actorId: null,
      ...(dueInMinutes !== undefined && { dueInMinutes }),
    });
    if (moved === undefined) throw new Error(`A sale could not take the step ${change}`);
  };
  const { state } = locked.sale;
  switch (state) {
    case 'reserved': {
      // Perhaps the buyer is paying at this moment. Only the provider knows, so a job asks it.
      const isUnasked = hasNoJob('payments.step', 'saleId', sales.id);
      if ((await tx.$count(sales, and(eq(sales.id, saleId), isUnasked))) === 0) return;
      return deps.jobs.send(tx, 'payments.step', { saleId });
    }
    case 'sold':
      return move('not_shipped');
    case 'shipped':
      await tx
        .update(shipments)
        .set({ deliveredAt: sql`now()`, deliveredBy: 'deadline' })
        .where(
          and(
            eq(shipments.saleId, saleId),
            eq(shipments.direction, 'to_buyer'),
            isNull(shipments.replacedAt),
          ),
        );
      return move('delivered');
    case 'delivered':
      // Whoever is suspended is locked out and cannot speak for themselves. And nobody is paid for a card that we
      // have taken down, perhaps as a fake. An admin decides, and the two are not told why.
      if (locked.item.removedAt === null && !(await isAnyoneSuspended(tx, locked))) {
        return move('inspection_over');
      }
      await openCheck(tx, saleId);
      return move('dispute_opened', windows.adminReminderMinutes);
    case 'disputed':
      return advanceDispute(tx, locked, move);
    case 'completed':
    case 'refunded':
    case 'cancelled':
      throw new Error('A sale that is over waits for something'); // the tables do not allow it
  }
}

async function advanceDispute(
  tx: Transaction,
  locked: LockedSale,
  move: (change: SaleChange) => Promise<void>,
): Promise<void> {
  const saleId = locked.sale.id;
  const [dispute] = await tx.select().from(disputes).where(eq(disputes.saleId, saleId));
  if (dispute === undefined) throw new Error('A disputed sale without a dispute');
  const askAdmin = async (event: DisputeEvent | null, answer: Dispute['answer']) => {
    if (event !== null) {
      const status = disputeAfter(dispute.status, event);
      if (status === undefined) throw new Error(`A dispute could not take the step ${event}`);
      await changeDispute(tx, dispute, { status, answer });
    }
    await tx
      .update(sales)
      .set({ dueAt: sql`now() + make_interval(mins => ${windows.adminReminderMinutes})` })
      .where(eq(sales.id, saleId));
    if (event === null) return; // it only waits for longer
    const about = { kind: 'dispute', groupId: saleId, refId: saleId, by: null } as const;
    await tell(tx, dealNews(about, DEAL_SIDES, locked.sale));
  };

  switch (dispute.status) {
    case 'seller':
      return askAdmin('not_answered', 'none');
    case 'admin':
      // It never ends by itself: paying would reward a fake, and a refund a false claim. See countWaiting().
      return askAdmin(null, dispute.answer);
    case 'return':
    case 'returning': {
      const isBack = dispute.status === 'returning';
      const wouldPayForRemoved = !isBack && locked.item.removedAt !== null;
      if (wouldPayForRemoved || (await isAnyoneSuspended(tx, locked))) {
        return askAdmin('locked_out', dispute.answer);
      }
      const decision = isBack ? 'refunded' : 'not_returned';
      const end = { status: 'closed', decision, closedAt: new Date() } as const;
      await changeDispute(tx, dispute, end);
      return move(isBack ? 'dispute_refunded' : 'dispute_rejected');
    }
    case 'closed':
      throw new Error('A disputed sale with a dispute that is over');
  }
}

async function changeDispute(
  tx: Transaction,
  dispute: Dispute,
  values: Partial<typeof disputes.$inferInsert>,
): Promise<void> {
  await tx.update(disputes).set(values).where(eq(disputes.id, dispute.id));
  const { status, answer, decision } = dispute;
  await writeAudit(tx, {
    actorId: null,
    action: 'dispute.changed',
    entity: 'dispute',
    entityId: dispute.id,
    before: { status, answer, decision },
    after: { ...values },
  });
}

async function openCheck(tx: Transaction, saleId: string): Promise<void> {
  const [opened] = await tx
    .insert(disputes)
    .values({ saleId, reason: 'check', status: 'admin' })
    .returning({ id: disputes.id });
  if (opened === undefined) throw new Error('The dispute was not saved');
  await writeAudit(tx, {
    actorId: null,
    action: 'dispute.opened',
    entity: 'dispute',
    entityId: opened.id,
    after: { saleId, reason: 'check', status: 'admin' },
  });
}

/** The buyer or the owner of the seller account. It locks neither: this transaction holds an item. */
async function isAnyoneSuspended(tx: Transaction, { sale }: LockedSale): Promise<boolean> {
  const isSuspended = and(
    eq(users.status, 'suspended'),
    sql`${users.id} in (${sale.buyerId}, (select owner_user_id from app.seller_accounts where id = ${sale.sellerId}))`,
  );
  return (await tx.$count(users, isSuspended)) > 0;
}

/**
 * The disputes that wait for an admin, for the alarm of the day (provider.check). They are the only sales that
 * the clock does not end.
 */
export async function countWaiting(
  db: Pick<Database, 'select'>,
): Promise<{ disputes: number; oldestHours: number }> {
  const [row] = await db
    .select({
      disputes: sql<number>`count(*)::int`,
      oldestHours: sql<number>`coalesce(floor(extract(epoch from now() - min(${disputes.createdAt})) / 3600), 0)::int`,
    })
    .from(disputes)
    .where(eq(disputes.status, 'admin'));
  return row ?? { disputes: 0, oldestHours: 0 };
}
